import { describe, expect, it } from 'vitest';
import { planNext, updateCps } from '../src/shared/scheduler.ts';

const cues = [
  { start: 0, end: 3, text: 'a' },
  { start: 3, end: 5, text: 'b' },
  { start: 10, end: 12, text: 'c' },
];
const base = {
  cues,
  baseRate: 1,
  maxRate: 1.8,
  playbackRate: 1,
  cps: 14,
  lateTolerance: 1.2,
};

describe('scheduler', () => {
  it('đọc câu hiện tại khi đã dịch', () => {
    const p = planNext({ ...base, translations: new Map([[0, 'Xin chào']]), spoken: new Set(), time: 0.1 });
    expect(p).toEqual({ index: 0, rate: 1 });
  });

  it('chờ khi chưa có bản dịch hoặc chưa tới giờ', () => {
    expect(planNext({ ...base, translations: new Map(), spoken: new Set(), time: 0.1 })).toBeNull();
    expect(planNext({ ...base, translations: new Map([[2, 'x']]), spoken: new Set([0, 1]), time: 6 })).toBeNull();
  });

  it('tăng tốc khi câu dài, không vượt maxRate', () => {
    const long = 'x'.repeat(60); // ~4.3s ở rate 1, chỉ có 3s
    const p = planNext({ ...base, translations: new Map([[0, long]]), spoken: new Set(), time: 0 })!;
    expect(p.rate).toBeGreaterThan(1.3);
    expect(p.rate).toBeLessThanOrEqual(1.8);
    const huge = planNext({ ...base, translations: new Map([[0, 'x'.repeat(500)]]), spoken: new Set(), time: 0 })!;
    expect(huge.rate).toBe(1.8);
  });

  it('bỏ câu đã quá trễ', () => {
    const p = planNext({ ...base, translations: new Map([[0, 'a'], [1, 'b']]), spoken: new Set(), time: 3.2 });
    expect(p?.index).toBe(1);
  });

  it('theo tốc độ phát video', () => {
    const p = planNext({ ...base, playbackRate: 1.5, translations: new Map([[0, 'hi']]), spoken: new Set(), time: 0 })!;
    expect(p.rate).toBe(1.5);
  });

  it('updateCps hội tụ về giá trị quan sát', () => {
    let c = 14;
    for (let i = 0; i < 30; i++) c = updateCps(c, 'x'.repeat(100), 1, (100 / 20 + 0.15) * 1000);
    expect(c).toBeCloseTo(20, 0);
  });
});
