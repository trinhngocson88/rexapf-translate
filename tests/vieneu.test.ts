import { describe, expect, it } from 'vitest';
import { planNext } from '../src/shared/scheduler.ts';
import type { Cue } from '../src/shared/types.ts';
import { audioCacheKey, billedChars, cleanForTts, groupVoices, mapVieneuError, speechBody, voiceLabel } from '../src/shared/vieneu.ts';

describe('VieNeu helpers', () => {
  it('cleanForTts bỏ thẻ ngoặc vuông và ký hiệu nhạc', () => {
    expect(cleanForTts('[Âm nhạc] ♪ Xin   chào [cười] mọi người')).toBe('Xin chào mọi người');
  });

  it('speechBody tạo ở tốc độ 1, mp3 24kHz, engine v4', () => {
    expect(speechBody('Xin chào', 'Ban Mai')).toEqual({
      model: 'vieneu-v4',
      input: 'Xin chào',
      voice: 'Ban Mai',
      response_format: 'mp3',
      sample_rate: 24000,
      speed: 1,
    });
  });

  it('mapVieneuError: 401/403 là lỗi nặng, 429/503 thử lại', () => {
    expect(mapVieneuError(401, '{"error":{"message":"bad key"}}', null).fatal).toBe(true);
    const q = mapVieneuError(403, '{"error":{"message":"Insufficient tokens"}}', null);
    expect(q.fatal).toBe(true);
    expect(q.error).toContain('Insufficient tokens');
    const r = mapVieneuError(429, '{}', '12');
    expect(r).toMatchObject({ fatal: false, retryAfter: 12 });
    expect(mapVieneuError(503, '', null)).toMatchObject({ fatal: false, retryAfter: 2 });
    expect(mapVieneuError(400, '{"error":{"message":"Unknown voice"}}', null).fatal).toBe(true);
  });

  it('audioCacheKey ổn định theo giọng + nội dung', async () => {
    const a = await audioCacheKey('Ban Mai', 'Xin chào');
    expect(a).toBe(await audioCacheKey('Ban Mai', 'Xin chào'));
    expect(a).not.toBe(await audioCacheKey('Ngọc Lan', 'Xin chào'));
    expect(a).toMatch(/^https:\/\/vieneu-cache\.vietsub\.local\/[0-9a-f]{64}$/);
  });

  it('billedChars tối thiểu 50', () => {
    expect(billedChars('ngắn')).toBe(50);
    expect(billedChars('x'.repeat(80))).toBe(80);
  });

  it('voiceLabel và groupVoices', () => {
    const voices = [
      { id: 'Ban Mai', name: 'Ban Mai', description: 'Nữ · Bắc · Tin tức, Rõ ràng', gender: 'female', region: 'north', kind: 'catalog' as const },
      { id: 'Ngọc Lan', gender: 'female', region: 'south', kind: 'catalog' as const },
      { id: 'clone_1', name: 'Giọng tôi', kind: 'cloned' as const },
    ];
    expect(voiceLabel(voices[0]!)).toBe('Ban Mai — Nữ · Bắc — Tin tức, Rõ ràng');
    expect(groupVoices(voices).map((g) => g.label)).toEqual(['Giọng nhân bản của bạn', 'Miền Bắc', 'Miền Nam']);
  });
});

describe('scheduler với audio tạo sẵn', () => {
  const cues: Cue[] = [
    { start: 0, end: 2, text: 'a' },
    { start: 2, end: 4, text: 'b' },
  ];
  const base = {
    cues,
    translations: new Map([
      [0, 'Câu một'],
      [1, 'Câu hai'],
    ]),
    spoken: new Set<number>(),
    time: 0.1,
    baseRate: 1,
    maxRate: 1.8,
    playbackRate: 1,
    cps: 14,
    lateTolerance: 1.2,
  };

  it('chờ audio nếu bắt buộc mà chưa có', () => {
    expect(planNext({ ...base, durations: new Map(), requireAudio: () => true })).toBeNull();
  });

  it('dùng thời lượng thật để tăng tốc (audio 3s, còn 1.9s)', () => {
    const p = planNext({ ...base, durations: new Map([[0, 3]]), requireAudio: () => true })!;
    expect(p.index).toBe(0);
    expect(p.rate).toBeGreaterThan(1.5);
    expect(p.rate).toBeLessThanOrEqual(1.8);
  });

  it('audio ngắn → giữ tốc độ cơ bản', () => {
    expect(planNext({ ...base, durations: new Map([[0, 1]]), requireAudio: () => true })).toEqual({ index: 0, rate: 1 });
  });

  it('không bắt buộc audio → ước lượng như cũ', () => {
    expect(planNext({ ...base, durations: new Map(), requireAudio: () => false })?.index).toBe(0);
  });
});
