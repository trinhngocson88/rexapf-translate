import { getLanguage } from './languages.ts';
import type { TranslateRequest } from './types.ts';

export interface LlmConfig {
  baseUrl: string; // ví dụ https://api.openai.com/v1
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function buildMessages(req: TranslateRequest): Array<{ role: 'system' | 'user'; content: string }> {
  const target = getLanguage(req.targetLang);
  const source = req.sourceLang && req.sourceLang !== 'auto' ? getLanguage(req.sourceLang).english : 'the source language';
  const system = [
    `You are a professional dubbing translator. Translate YouTube subtitle lines from ${source} into natural, spoken ${target.english}.`,
    'Rules:',
    '- The translation will be read aloud by text-to-speech in sync with the video, so keep it concise and conversational.',
    `- Each line has a character budget "max". Stay within it; shorten or paraphrase when needed while keeping the meaning.`,
    '- Keep line count and order exactly the same. Never merge, split, skip or add lines.',
    '- Lines may be fragments of a longer sentence; translate them so they flow when read consecutively.',
    '- Keep names, brands and code as-is. Write numbers so they are easy to read aloud.',
    '- Do not add notes, quotes or explanations.',
    'Output ONLY a JSON object: {"t": ["line 1", "line 2", ...]}',
  ].join('\n');

  const lines = req.items.map((it, i) => ({
    i,
    text: it.text,
    max: Math.max(12, Math.round(it.dur * target.cps * 1.15)),
  }));
  const parts: string[] = [];
  if (req.title) parts.push(`Video title: ${req.title}`);
  if (req.context.length) parts.push(`Previous lines (context only, do not translate):\n${req.context.join('\n')}`);
  parts.push(`Translate these ${lines.length} lines:\n${JSON.stringify(lines)}`);
  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/** Tách mảng bản dịch từ phản hồi của LLM (chịu được code fence, văn bản thừa). */
export function parseTranslations(content: string, expected: number): string[] {
  let s = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const candidates: unknown[] = [];
  try {
    candidates.push(JSON.parse(s));
  } catch {
    const obj = s.match(/\{[\s\S]*\}/);
    const arr = s.match(/\[[\s\S]*\]/);
    for (const m of [obj, arr]) {
      if (!m) continue;
      try {
        candidates.push(JSON.parse(m[0]));
      } catch {
        /* bỏ qua */
      }
    }
  }
  for (const c of candidates) {
    let arr: unknown = c;
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      const o = c as Record<string, unknown>;
      arr = o.t ?? o.translations ?? o.lines ?? Object.values(o).find(Array.isArray);
    }
    if (Array.isArray(arr)) {
      const out = arr.map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as any).text ?? (x as any).t ?? '') : String(x ?? '')).trim());
      if (out.length === expected) return out;
      if (out.length > expected) return out.slice(0, expected);
      throw new Error(`LLM trả về ${out.length}/${expected} dòng`);
    }
  }
  // Dự phòng: mỗi dòng một bản dịch.
  s = s.trim();
  const lines = s.split('\n').map((l) => l.replace(/^\s*\d+[.):\-]\s*/, '').trim()).filter(Boolean);
  if (lines.length === expected) return lines;
  throw new Error('Không đọc được phản hồi của LLM');
}

export function chatCompletionsUrl(baseUrl: string): string {
  const b = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  return `${b}/chat/completions`;
}

/** Gọi API tương thích OpenAI để dịch một lô câu. */
export async function translateWithLlm(req: TranslateRequest, cfg: LlmConfig): Promise<string[]> {
  if (!req.items.length) return [];
  const f = cfg.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 60000);
  try {
    const res = await f(chatCompletionsUrl(cfg.baseUrl), {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        messages: buildMessages(req),
      }),
    });
    const bodyText = await res.text();
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
    let json: any;
    try {
      json = JSON.parse(bodyText);
    } catch {
      throw new Error(`LLM trả về không phải JSON: ${bodyText.slice(0, 200)}`);
    }
    const content: string = json?.choices?.[0]?.message?.content ?? '';
    if (!content) throw new Error('LLM trả về nội dung rỗng');
    return parseTranslations(content, req.items.length);
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('LLM quá thời gian chờ');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Dịch có tự chia nhỏ lô khi LLM trả lệch số dòng. */
export async function translateRobust(req: TranslateRequest, cfg: LlmConfig): Promise<string[]> {
  try {
    return await translateWithLlm(req, cfg);
  } catch (e) {
    if (req.items.length <= 4 || /HTTP 4(01|03)/.test(String(e))) throw e;
    const mid = Math.ceil(req.items.length / 2);
    const a = await translateRobust({ ...req, items: req.items.slice(0, mid) }, cfg);
    const b = await translateRobust(
      { ...req, items: req.items.slice(mid), context: req.items.slice(Math.max(0, mid - 3), mid).map((x) => x.text) },
      cfg,
    );
    return [...a, ...b];
  }
}
