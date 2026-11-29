import { describe, expect, it, vi } from 'vitest';
import { buildMessages, chatCompletionsUrl, parseTranslations, translateRobust, translateWithLlm } from '../src/shared/translate.ts';

const req = {
  items: [
    { text: 'Hello', dur: 1 },
    { text: 'World', dur: 2 },
  ],
  sourceLang: 'en',
  targetLang: 'vi',
  context: ['prev'],
};

function fakeFetch(content: string, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status }));
}

describe('translate', () => {
  it('chatCompletionsUrl', () => {
    expect(chatCompletionsUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1/chat/completions');
    expect(chatCompletionsUrl('http://x/v1/chat/completions')).toBe('http://x/v1/chat/completions');
  });

  it('prompt chứa ngôn ngữ đích và giới hạn ký tự', () => {
    const m = buildMessages(req);
    expect(m[0]!.content).toContain('Vietnamese');
    expect(m[1]!.content).toContain('"max"');
    expect(m[1]!.content).toContain('prev');
  });

  it('parseTranslations chịu được code fence và nhiều dạng', () => {
    expect(parseTranslations('```json\n{"t":["a","b"]}\n```', 2)).toEqual(['a', 'b']);
    expect(parseTranslations('Here: ["a","b"]', 2)).toEqual(['a', 'b']);
    expect(parseTranslations('{"translations":[{"text":"a"},{"text":"b"}]}', 2)).toEqual(['a', 'b']);
    expect(parseTranslations('1. a\n2. b', 2)).toEqual(['a', 'b']);
    expect(() => parseTranslations('{"t":["a"]}', 2)).toThrow();
  });

  it('gọi API tương thích OpenAI', async () => {
    const f = fakeFetch('{"t":["Xin chào","Thế giới"]}');
    const out = await translateWithLlm(req, { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', fetchImpl: f as any });
    expect(out).toEqual(['Xin chào', 'Thế giới']);
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toBe('https://x/v1/chat/completions');
    expect(init.headers.authorization).toBe('Bearer k');
    expect(JSON.parse(init.body).model).toBe('m');
  });

  it('báo lỗi HTTP', async () => {
    const f = vi.fn(async () => new Response('bad key', { status: 401 }));
    await expect(translateWithLlm(req, { baseUrl: 'https://x', apiKey: '', model: 'm', fetchImpl: f as any })).rejects.toThrow(/401/);
  });

  it('translateRobust chia đôi lô khi LLM trả lệch số dòng', async () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ text: `s${i}`, dur: 2 }));
    const f = vi.fn(async (_u: string, init: any) => {
      const body = JSON.parse(init.body);
      const lines = JSON.parse(body.messages[1].content.split('lines:\n')[1]);
      const t = lines.map((l: any) => `v${l.text}`);
      if (lines.length === 8) t.pop(); // lô đầu thiếu 1 dòng
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t }) } }] }));
    });
    const out = await translateRobust({ ...req, items }, { baseUrl: 'https://x', apiKey: '', model: 'm', fetchImpl: f as any });
    expect(out).toEqual(items.map((i) => `v${i.text}`));
    expect(f).toHaveBeenCalledTimes(3);
  });
});
