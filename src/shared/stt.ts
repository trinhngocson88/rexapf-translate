/**
 * Nhận dạng giọng nói (RexAPF `/v1/audio/transcriptions`, SenseVoice) cho video không có phụ đề:
 * chia audio thành đoạn ≤ 120 s tại chỗ im lặng, mã hóa WAV 16 kHz, đổi kết quả thành câu phụ đề.
 */
import { baseLang } from './languages.ts';
import type { Chunk } from './types.ts';

export const STT_SAMPLE_RATE = 16000;
/** Gom segment HLS tới khi đủ ngần này giây audio rồi mới gửi (máy chủ nhận tối đa 120 s). */
export const STT_TARGET_SECONDS = 90;
/** Đoạn đầu ngắn hơn để bắt đầu thuyết minh sớm. */
export const STT_FIRST_SECONDS = 30;
/** Ngôn ngữ SenseVoice nhận làm gợi ý; còn lại để máy chủ tự nhận. */
export const STT_LANGUAGES = ['zh', 'en', 'ja', 'ko', 'yue'] as const;

export interface SttSegment {
  start: number;
  end: number;
  text: string;
  language?: string;
}

export interface SttResponse {
  text: string;
  language: string | null;
  duration: number;
  segments: SttSegment[];
  remaining_seconds?: number;
}

export type SttResult =
  | { ok: true; language: string | null; segments: SttSegment[]; remainingSeconds?: number }
  | { ok: false; fatal: boolean; error: string; retryAfter?: number };

/** Ngôn ngữ gợi ý gửi máy chủ từ cài đặt "Ngôn ngữ gốc" (hoặc ngôn ngữ đã nhận ở đoạn trước). */
export function sttLanguageHint(lang: string | null | undefined): string {
  const b = lang ? baseLang(lang) : '';
  return (STT_LANGUAGES as readonly string[]).includes(b) ? b : 'auto';
}

export function sttUrl(base: string, language: string): string {
  return `${base.replace(/\/+$/, '')}/v1/audio/transcriptions?language=${encodeURIComponent(language)}`;
}

/** PCM float [-1, 1] mono 16 kHz → WAV PCM16 (định dạng chuẩn máy chủ yêu cầu). */
export function encodeWav16k(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, STT_SAMPLE_RATE, true);
  v.setUint32(28, STT_SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return out;
}

/** Vị trí (mẫu) có năng lượng thấp nhất trong [from, to) giây — điểm cắt ít khả năng chặt ngang một từ. */
export function quietestCut(samples: Float32Array, fromSec: number, toSec: number, windowSec = 0.2): number {
  const win = Math.max(1, Math.round(windowSec * STT_SAMPLE_RATE));
  const from = Math.max(0, Math.round(fromSec * STT_SAMPLE_RATE));
  const to = Math.min(samples.length - win, Math.round(toSec * STT_SAMPLE_RATE));
  if (to <= from) return Math.min(samples.length, Math.max(from, 0));
  const step = Math.max(1, win >> 2);
  let best = from;
  let bestE = Infinity;
  for (let i = from; i <= to; i += step) {
    let e = 0;
    for (let k = i; k < i + win; k += 4) e += samples[k]! * samples[k]!;
    if (e < bestE) {
      bestE = e;
      best = i;
    }
  }
  return best + (win >> 1);
}

export interface HlsSegment {
  url: string;
  start: number;
  duration: number;
}

/** Chọn các segment tiếp theo cần tải để đoạn gửi đi (kể cả phần dư của lần trước) đạt ~targetSec. */
export function planSttBatch(segments: HlsSegment[], next: number, carrySec: number, targetSec = STT_TARGET_SECONDS): number[] {
  const idx: number[] = [];
  let total = carrySec;
  for (let i = next; i < segments.length && (total < targetSec || !idx.length); i++) {
    idx.push(i);
    total += segments[i]!.duration;
  }
  return idx;
}

/**
 * Quyết định gửi bao nhiêu mẫu của bộ đệm PCM: hết video thì gửi hết; còn lại cắt tại khoảng lặng
 * trong 40 % cuối, phần sau giữ lại ghép với lô kế tiếp.
 */
export function sttCutPoint(samples: Float32Array, last: boolean): number {
  const total = samples.length / STT_SAMPLE_RATE;
  if (last || total < 12) return samples.length;
  return quietestCut(samples, total * 0.6, total - 0.5);
}

const SENTENCE = /(?<=[.!?。！？])\s*/u;
const CLAUSE = /(?<=[,;，；、])\s*/u;
const weight = (s: string) => s.replace(/\s+/g, '').length || 1;

/** Chia một đoạn nhận dạng dài (tới 30 s) thành câu; thời gian chia theo số ký tự. */
export function splitSegment(seg: SttSegment, maxDur = 8): Chunk[] {
  const text = seg.text.trim();
  if (!text) return [];
  const dur = Math.max(0.1, seg.end - seg.start);
  let parts = text.split(SENTENCE).filter(Boolean);
  if (dur > maxDur)
    parts = parts.flatMap((p) => (weight(p) / weight(text)) * dur > maxDur ? p.split(CLAUSE).filter(Boolean) : [p]);
  const total = parts.reduce((a, p) => a + weight(p), 0);
  const out: Chunk[] = [];
  let t = seg.start;
  for (const p of parts) {
    const d = (weight(p) / total) * dur;
    out.push({ start: t, end: t + d, text: p.trim() });
    t += d;
  }
  return out;
}

/** Kết quả nhận dạng của một đoạn (mốc trong đoạn) → các đoạn phụ đề theo thời gian video. */
export function sttToChunks(segments: SttSegment[], offset: number): Chunk[] {
  return segments
    .filter((s) => s.text && /[\p{L}\p{N}]/u.test(s.text))
    .flatMap((s) => splitSegment({ ...s, start: s.start + offset, end: s.end + offset }));
}

/** Ngôn ngữ chiếm đa số trong kết quả (để khóa gợi ý cho các đoạn sau). */
export function dominantLanguage(segments: SttSegment[]): string | null {
  const n = new Map<string, number>();
  for (const s of segments) if (s.language) n.set(s.language, (n.get(s.language) ?? 0) + weight(s.text));
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function mapSttError(status: number, bodyText: string, retryAfter: string | null): Extract<SttResult, { ok: false }> {
  let code = '';
  let detail = '';
  let remaining: number | undefined;
  try {
    const j = JSON.parse(bodyText);
    code = String(j?.error?.code ?? '');
    detail = String(j?.error?.message ?? '');
    remaining = j?.error?.remaining_seconds;
  } catch {
    detail = bodyText.slice(0, 160);
  }
  const ra = retryAfter ? Number(retryAfter) : undefined;
  switch (status) {
    case 401:
      return { ok: false, fatal: true, error: 'API key RexAPF không hợp lệ (Cài đặt → Giọng đọc)' };
    case 403:
      return { ok: false, fatal: true, error: 'Tài khoản RexAPF bị khóa' };
    case 404:
      return { ok: false, fatal: true, error: 'Máy chủ RexAPF chưa hỗ trợ nhận dạng giọng nói' };
    case 413:
    case 415:
    case 400:
      return { ok: false, fatal: true, error: `Audio không hợp lệ${detail ? ` (${detail})` : ''}` };
    case 429:
      if (code === 'daily_quota_exceeded')
        return { ok: false, fatal: true, error: `Hết phút nhận dạng giọng nói miễn phí hôm nay${remaining ? ` (còn ${Math.round(remaining)} giây)` : ''}` };
      return { ok: false, fatal: false, retryAfter: Number.isFinite(ra) ? ra : 3, error: 'Máy chủ nhận dạng đang bận, thử lại…' };
    case 503:
      if (code === 'disabled') return { ok: false, fatal: true, error: 'Máy chủ RexAPF chưa bật nhận dạng giọng nói' };
      return { ok: false, fatal: false, retryAfter: Number.isFinite(ra) ? ra : 10, error: 'Máy chủ đang chuẩn bị mô hình nhận dạng, thử lại…' };
    default:
      return { ok: false, fatal: status < 500, error: `RexAPF STT HTTP ${status}${detail ? `: ${detail}` : ''}` };
  }
}

/** Base64 ⇄ bytes (gửi WAV qua chrome.runtime.sendMessage chỉ nhận JSON). */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
