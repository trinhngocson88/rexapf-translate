/**
 * Tiện ích thuần cho VieNeu TTS (https://docs.vieneu.io) — không phụ thuộc chrome.*, để kiểm thử được.
 * Endpoint dùng: POST {base}/audio/speech (tương thích OpenAI), GET {base}/voices, GET {base}/balance.
 */
import type { SynthResult, VieneuVoice } from './types.ts';

export const VIENEU_ORIGIN = 'https://api.vieneu.io/*';
export const VIENEU_MIN_BILLED_CHARS = 50;

/**
 * Làm sạch câu trước khi gửi: VieNeu hiểu `[cười]`, `[0.5]`… là thẻ cảm xúc / ngắt nghỉ,
 * nên bỏ ngoặc vuông do LLM hoặc phụ đề sinh ra để không bị đọc lạ (và không tốn ký tự thừa).
 */
export function cleanForTts(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[♪♫*_#<>{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function speechBody(text: string, voice: string) {
  return {
    model: 'vieneu-v4',
    input: text,
    voice,
    response_format: 'mp3',
    sample_rate: 24000,
    speed: 1, // tạo ở tốc độ chuẩn, tăng tốc lúc phát (giữ cao độ) → dùng lại được cache
  };
}

/** Diễn giải lỗi HTTP của VieNeu thành thông báo tiếng Việt + có nên chuyển hẳn sang giọng Chrome không. */
export function mapVieneuError(status: number, bodyText: string, retryAfter: string | null): Extract<SynthResult, { ok: false }> {
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    const m = j?.error?.message ?? j?.message;
    detail = Array.isArray(m) ? m.join('; ') : String(m ?? '');
  } catch {
    detail = bodyText.slice(0, 160);
  }
  const ra = retryAfter ? Number(retryAfter) : undefined;
  switch (status) {
    case 401:
      return { ok: false, fatal: true, error: 'API key VieNeu không hợp lệ hoặc đã bị thu hồi' };
    case 403:
      return { ok: false, fatal: true, error: `VieNeu từ chối: hết token hoặc gói đã hết hạn${detail ? ` (${detail})` : ''}` };
    case 400:
      return { ok: false, fatal: /voice|giọng/i.test(detail), error: `VieNeu: yêu cầu không hợp lệ${detail ? ` (${detail})` : ''}` };
    case 429:
      return { ok: false, fatal: false, retryAfter: Number.isFinite(ra) ? ra : 5, error: 'VieNeu: vượt giới hạn tốc độ / hạn mức ngày' };
    case 503:
      return { ok: false, fatal: false, retryAfter: Number.isFinite(ra) ? ra : 2, error: 'VieNeu đang bận, thử lại…' };
    default:
      return { ok: false, fatal: false, error: `VieNeu HTTP ${status}${detail ? `: ${detail}` : ''}` };
  }
}

/** Khóa cache audio: engine + giọng + nội dung đã làm sạch (engine 'v4' = VieNeu, 'edge' = RexAPF). */
export async function audioCacheKey(voice: string, text: string, engine = 'v4'): Promise<string> {
  const data = new TextEncoder().encode(`${engine}|${voice}|${text}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `https://vieneu-cache.vietsub.local/${hex}`;
}

const REGION: Record<string, string> = { north: 'Bắc', central: 'Trung', south: 'Nam' };

export function voiceLabel(v: VieneuVoice): string {
  const name = v.name && v.name !== v.id ? `${v.id} (${v.name})` : v.id;
  const desc = (v.description ?? '').split('·').slice(2).join('·').trim();
  const g = v.gender === 'female' ? 'Nữ' : v.gender === 'male' ? 'Nam' : '';
  const r = v.region ? REGION[v.region] ?? v.region : '';
  return [name, [g, r].filter(Boolean).join(' · '), desc].filter(Boolean).join(' — ');
}

/** Nhóm giọng để hiển thị: giọng nhân bản của bạn, rồi theo miền. */
export function groupVoices(voices: VieneuVoice[]): Array<{ label: string; voices: VieneuVoice[] }> {
  const groups: Array<{ label: string; voices: VieneuVoice[] }> = [
    { label: 'Giọng nhân bản của bạn', voices: voices.filter((v) => v.kind === 'cloned') },
    { label: 'Miền Bắc', voices: [] },
    { label: 'Miền Trung', voices: [] },
    { label: 'Miền Nam', voices: [] },
    { label: 'Khác', voices: [] },
  ];
  for (const v of voices) {
    if (v.kind === 'cloned') continue;
    const g = v.region === 'north' ? 1 : v.region === 'central' ? 2 : v.region === 'south' ? 3 : 4;
    groups[g]!.voices.push(v);
  }
  return groups.filter((g) => g.voices.length);
}

/** Số ký tự bị tính cho một lần gọi (VieNeu tính tối thiểu 50). */
export function billedChars(text: string): number {
  return Math.max(VIENEU_MIN_BILLED_CHARS, text.length);
}
