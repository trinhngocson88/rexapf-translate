import type { Chunk, Cue } from './types.ts';

/** Định dạng json3 của YouTube timedtext. */
export interface Json3 {
  events?: Array<{
    tStartMs?: number;
    dDurationMs?: number;
    aAppend?: number;
    segs?: Array<{ utf8?: string; tOffsetMs?: number }>;
  }>;
}

const SENTENCE_END = /[.?!。？！…]["'”’)\]]*$/;
const NOISE = /\[[^\]]*\]|\([^)]*(music|applause|laughter|nhạc|vỗ tay)[^)]*\)|♪+|♫+/gi;

/** Làm sạch một đoạn văn bản phụ đề. */
export function cleanText(s: string): string {
  return s.replace(NOISE, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Chuyển json3 thành các đoạn nhỏ có mốc thời gian.
 * Phụ đề tự động (ASR) có mốc thời gian theo từng từ (tOffsetMs);
 * phụ đề thủ công thường là một dòng mỗi event.
 */
export function json3ToChunks(data: Json3): Chunk[] {
  const raw: Array<{ start: number; evEnd: number; text: string }> = [];
  for (const ev of data.events ?? []) {
    if (!ev.segs || ev.aAppend) continue;
    const t0 = (ev.tStartMs ?? 0) / 1000;
    const evEnd = t0 + (ev.dDurationMs ?? 0) / 1000;
    for (const seg of ev.segs) {
      const text = (seg.utf8 ?? '').replace(/\n/g, ' ');
      if (!text.trim()) continue;
      raw.push({ start: t0 + (seg.tOffsetMs ?? 0) / 1000, evEnd, text });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  const chunks: Chunk[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i]!;
    const next = raw[i + 1];
    let end = cur.evEnd > cur.start ? cur.evEnd : cur.start + 0.5;
    if (next && next.start < end) end = Math.max(next.start, cur.start + 0.05);
    end = Math.min(end, cur.start + 6);
    chunks.push({ start: cur.start, end, text: cur.text.trim() });
  }
  return chunks;
}

export interface MergeOptions {
  maxDuration: number; // giây
  maxChars: number;
  gapBreak: number; // khoảng lặng (giây) đủ để ngắt câu
  minDuration: number; // câu kết thúc bằng dấu chấm phải dài ít nhất ngần này
}

const DEFAULT_MERGE: MergeOptions = { maxDuration: 9, maxChars: 240, gapBreak: 1.2, minDuration: 0.8 };

/** Gộp các đoạn nhỏ thành câu phù hợp cho việc dịch và đọc. */
export function mergeChunks(chunks: Chunk[], opts: Partial<MergeOptions> = {}): Cue[] {
  const o = { ...DEFAULT_MERGE, ...opts };
  const cues: Cue[] = [];
  let cur: Cue | null = null;

  const flush = () => {
    if (cur) {
      const text = cleanText(cur.text);
      if (text) cues.push({ ...cur, text });
    }
    cur = null;
  };

  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i]!;
    const text = ch.text.trim();
    if (!text || !cleanText(text)) continue; // bỏ đoạn chỉ có [Music], ♪…
    if (cur) {
      const c: Cue = cur;
      const gap = ch.start - c.end;
      const tooLong = ch.end - c.start > o.maxDuration || c.text.length + text.length > o.maxChars;
      if (gap > o.gapBreak || tooLong) flush();
    }
    if (!cur) cur = { start: ch.start, end: ch.end, text };
    else {
      const c: Cue = cur;
      c.text = joinText(c.text, text);
      c.end = Math.max(c.end, ch.end);
    }
    const c: Cue = cur;
    if (SENTENCE_END.test(c.text) && c.end - c.start >= o.minDuration) flush();
  }
  flush();

  // Kéo dài end tới sát câu kế tiếp để có thêm "khoảng thở" cho giọng đọc.
  for (let i = 0; i < cues.length; i++) {
    const next = cues[i + 1];
    const c = cues[i]!;
    if (next) c.end = Math.max(c.end, Math.min(next.start, c.end + 1.5));
  }
  return cues;
}

function joinText(a: string, b: string): string {
  // Ngôn ngữ CJK không dùng khoảng trắng.
  if (/[\u3040-\u30ff\u3400-\u9fff]$/.test(a) && /^[\u3040-\u30ff\u3400-\u9fff]/.test(b)) return a + b;
  return `${a} ${b}`;
}

export function json3ToCues(data: Json3, opts?: Partial<MergeOptions>): Cue[] {
  return mergeChunks(json3ToChunks(data), opts);
}

/** Phụ đề đã dịch sẵn (YouTube auto-translate): giữ nguyên từng event, chỉ gộp các event quá ngắn. */
export function json3ToCuesKeepLines(data: Json3): Cue[] {
  return mergeChunks(json3ToChunks(data), { maxDuration: 7, gapBreak: 0.6 });
}

/** Tìm vị trí câu đầu tiên có end > t (tìm nhị phân). */
export function findCueIndex(cues: Cue[], t: number): number {
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid]!.end <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
