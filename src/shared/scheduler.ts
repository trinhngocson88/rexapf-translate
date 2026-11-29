/**
 * Logic thuần (không phụ thuộc DOM) để quyết định đọc câu nào, với tốc độ bao nhiêu.
 * Tách riêng để kiểm thử được.
 */
import type { Cue } from './types.ts';
import { findCueIndex } from './captions.ts';

export interface SpeechPlan {
  index: number;
  rate: number;
}

export interface PlanInput {
  cues: Cue[];
  translations: Map<number, string>;
  spoken: Set<number>;
  time: number; // video.currentTime
  baseRate: number;
  maxRate: number;
  playbackRate: number;
  cps: number; // ký tự / giây ở rate 1.0 (đã hiệu chỉnh)
  lateTolerance: number; // được phép đọc trễ tối đa bao nhiêu giây so với start
  /** Thời lượng thật (giây, ở tốc độ 1) của audio đã tạo sẵn — dùng thay cho ước lượng cps. */
  durations?: Map<number, number>;
  /** Trả true nếu câu i phải chờ audio tạo sẵn (giọng cloud); chưa có thì chờ, quá trễ thì bỏ. */
  requireAudio?: (index: number) => boolean;
}

/** Ước lượng thời gian (giây) đọc một câu ở rate cho trước. */
export function estimateSeconds(text: string, rate: number, cps: number): number {
  return text.length / (cps * rate) + 0.15;
}

/**
 * Chọn câu cần đọc tại thời điểm `time`. Trả null nếu chưa có gì để đọc.
 * - Chỉ đọc câu đã có bản dịch và chưa đọc.
 * - Bỏ qua câu đã quá trễ (để không bị lệch dồn).
 * - Tăng tốc khi thời gian còn lại của câu không đủ.
 */
export function planNext(p: PlanInput): SpeechPlan | null {
  const i0 = findCueIndex(p.cues, p.time);
  // Xét câu hiện tại và vài câu ngay trước (phòng trường hợp vừa đọc xong câu dài).
  for (let i = Math.max(0, i0 - 2); i < Math.min(p.cues.length, i0 + 1); i++) {
    const cue = p.cues[i]!;
    if (p.spoken.has(i)) continue;
    const text = p.translations.get(i);
    if (text === undefined) continue;
    if (p.time < cue.start - 0.05) return null; // chưa tới lúc
    const late = p.time - cue.start;
    if (late > p.lateTolerance && late > (cue.end - cue.start) * 0.5) continue; // quá trễ → bỏ
    if (!text.trim()) continue;
    // Thời gian còn lại (theo đồng hồ thực) cho tới khi câu kế tiếp bắt đầu.
    const next = p.cues[i + 1];
    const windowEnd = next ? Math.max(cue.end, next.start) : cue.end + 2;
    const available = Math.max(0.4, (windowEnd - p.time) / p.playbackRate);
    const base = p.baseRate * p.playbackRate;
    const dur = p.durations?.get(i);
    if (dur === undefined && p.requireAudio?.(i)) return null; // chờ audio sẵn sàng
    const need = dur !== undefined ? dur / base + 0.05 : estimateSeconds(text, base, p.cps);
    let rate = base;
    if (need > available) rate = base * (need / available);
    rate = Math.min(Math.max(rate, base), p.maxRate * Math.max(1, p.playbackRate));
    return { index: i, rate: Math.round(rate * 100) / 100 };
  }
  return null;
}

/** Cập nhật ước lượng cps theo kết quả thực tế (trung bình trượt). */
export function updateCps(prev: number, text: string, rate: number, ms: number): number {
  if (ms < 400 || text.length < 8) return prev;
  const observed = text.length / (((ms / 1000) - 0.15) * rate);
  if (!isFinite(observed) || observed <= 1 || observed > 60) return prev;
  return prev * 0.8 + observed * 0.2;
}
