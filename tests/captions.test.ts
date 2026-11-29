import { describe, expect, it } from 'vitest';
import { cleanText, findCueIndex, json3ToChunks, json3ToCues } from '../src/shared/captions.ts';

const asr = {
  events: [
    { tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: 'hello' }, { utf8: ' everyone', tOffsetMs: 400 }, { utf8: ' welcome', tOffsetMs: 900 }] },
    { tStartMs: 1500, dDurationMs: 10, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 1600, dDurationMs: 4000, segs: [{ utf8: 'back' }, { utf8: ' to', tOffsetMs: 300 }, { utf8: ' the channel.', tOffsetMs: 500 }] },
    { tStartMs: 5000, dDurationMs: 3000, segs: [{ utf8: '[Music]' }] },
    { tStartMs: 9000, dDurationMs: 2000, segs: [{ utf8: 'today we talk' }] },
    { tStartMs: 11000, dDurationMs: 2000, segs: [{ utf8: 'about TypeScript!' }] },
  ],
};

describe('captions', () => {
  it('chuyển json3 thành đoạn có mốc theo từng từ', () => {
    const ch = json3ToChunks(asr);
    expect(ch[0]).toMatchObject({ start: 0, text: 'hello' });
    expect(ch[1]!.start).toBeCloseTo(0.4);
    // end của từ không vượt quá start của từ kế tiếp
    expect(ch[0]!.end).toBeLessThanOrEqual(ch[1]!.start);
  });

  it('gộp thành câu, bỏ [Music], ngắt theo dấu câu và khoảng lặng', () => {
    const cues = json3ToCues(asr);
    expect(cues.map((c) => c.text)).toEqual(['hello everyone welcome back to the channel.', 'today we talk about TypeScript!']);
    expect(cues[0]!.start).toBe(0);
    expect(cues[1]!.start).toBe(9);
  });

  it('cắt câu quá dài', () => {
    const events = Array.from({ length: 30 }, (_, i) => ({ tStartMs: i * 1000, dDurationMs: 1000, segs: [{ utf8: `word${i}` }] }));
    const cues = json3ToCues({ events });
    expect(cues.length).toBeGreaterThan(2);
    for (const c of cues) expect(c.end - c.start).toBeLessThanOrEqual(10.6);
  });

  it('cleanText', () => {
    expect(cleanText('  ♪ hi [Applause]  there ')).toBe('hi there');
  });

  it('findCueIndex', () => {
    const cues = [
      { start: 0, end: 2, text: 'a' },
      { start: 3, end: 5, text: 'b' },
      { start: 6, end: 8, text: 'c' },
    ];
    expect(findCueIndex(cues, 0)).toBe(0);
    expect(findCueIndex(cues, 2.5)).toBe(1);
    expect(findCueIndex(cues, 4)).toBe(1);
    expect(findCueIndex(cues, 9)).toBe(3);
  });
});
