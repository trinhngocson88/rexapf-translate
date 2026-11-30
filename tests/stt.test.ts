import { describe, expect, it } from 'vitest';
import { parseMediaPlaylist } from '../src/shared/hls.ts';
import {
  base64ToBytes,
  bytesToBase64,
  dominantLanguage,
  encodeWav16k,
  mapSttError,
  planSttBatch,
  quietestCut,
  splitSegment,
  STT_SAMPLE_RATE,
  sttCutPoint,
  sttLanguageHint,
  sttToChunks,
  sttUrl,
} from '../src/shared/stt.ts';

const tone = (sec: number, amp = 0.5) => Float32Array.from({ length: Math.round(sec * STT_SAMPLE_RATE) }, (_, i) => amp * Math.sin(i / 3));

describe('WAV 16 kHz', () => {
  it('header PCM16 mono chuẩn 44 byte', () => {
    const w = encodeWav16k(Float32Array.from([0, 1, -1, 2]));
    const v = new DataView(w.buffer);
    expect(String.fromCharCode(...w.subarray(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...w.subarray(8, 16))).toBe('WAVEfmt ');
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(8);
    expect(w.length).toBe(52);
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true), v.getInt16(50, true)]).toEqual([0, 32767, -32768, 32767]);
  });
  it('base64 khứ hồi', () => {
    const b = Uint8Array.from({ length: 70000 }, (_, i) => i % 251);
    expect(base64ToBytes(bytesToBase64(b))).toEqual(b);
  });
});

describe('chia đoạn audio', () => {
  it('cắt ở chỗ lặng', () => {
    const a = tone(10);
    a.fill(0, 7 * STT_SAMPLE_RATE, 7.4 * STT_SAMPLE_RATE);
    const cut = quietestCut(a, 6, 9.5) / STT_SAMPLE_RATE;
    expect(cut).toBeGreaterThan(7);
    expect(cut).toBeLessThan(7.4);
  });
  it('đoạn cuối gửi hết; đoạn giữa cắt ở 60–100 %', () => {
    const a = tone(90);
    expect(sttCutPoint(a, true)).toBe(a.length);
    const c = sttCutPoint(a, false) / STT_SAMPLE_RATE;
    expect(c).toBeGreaterThanOrEqual(54);
    expect(c).toBeLessThanOrEqual(90);
  });
  it('lập lô segment ~90 s, tính cả phần dư', () => {
    const segs = Array.from({ length: 40 }, (_, i) => ({ url: `${i}`, start: i * 3, duration: 3 }));
    expect(planSttBatch(segs, 0, 0)).toHaveLength(30);
    expect(planSttBatch(segs, 30, 30)).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38, 39]);
    expect(planSttBatch(segs, 40, 5)).toEqual([]);
    expect(planSttBatch(segs, 10, 95)).toEqual([10]); // luôn tải ít nhất 1 segment
  });
  it('playlist audio X có thời lượng segment', () => {
    const pl = parseMediaPlaylist('#EXTM3U\n#EXT-X-MAP:URI="/i.mp4"\n#EXTINF:3.000,\n/0.m4s\n#EXTINF:1.218,\n/1.m4s\n#EXT-X-ENDLIST', 'https://video.twimg.com/a/b.m3u8');
    expect(pl.durations).toEqual([3, 1.218]);
    expect(pl.init).toBe('https://video.twimg.com/i.mp4');
  });
});

describe('kết quả nhận dạng → câu', () => {
  it('cộng mốc đoạn, bỏ đoạn không có chữ', () => {
    const c = sttToChunks(
      [
        { start: 0.5, end: 2, text: 'Hello there.' },
        { start: 3, end: 4, text: '…' },
      ],
      90,
    );
    expect(c).toEqual([{ start: 90.5, end: 92, text: 'Hello there.' }]);
  });
  it('chia đoạn dài theo câu, thời gian theo số ký tự', () => {
    const c = splitSegment({ start: 0, end: 10, text: 'One two three. Four five six seven eight nine ten.' });
    expect(c.map((x) => x.text)).toEqual(['One two three.', 'Four five six seven eight nine ten.']);
    expect(c[0]!.end).toBeCloseTo(c[1]!.start);
    expect(c[1]!.end).toBeCloseTo(10);
    expect(c[0]!.end - c[0]!.start).toBeLessThan(c[1]!.end - c[1]!.start);
  });
  it('tiếng Trung: chia theo dấu câu CJK', () => {
    const t = '今天天气很好，我们去公园散步。然后一起吃饭吧！';
    expect(splitSegment({ start: 0, end: 12, text: t }).map((x) => x.text)).toEqual(['今天天气很好，我们去公园散步。', '然后一起吃饭吧！']);
    // Câu quá dài (> 8 s) → chia tiếp theo dấu phẩy.
    expect(splitSegment({ start: 0, end: 20, text: t }).map((x) => x.text)).toEqual(['今天天气很好，', '我们去公园散步。', '然后一起吃饭吧！']);
  });
  it('ngôn ngữ chính + gợi ý ngôn ngữ', () => {
    expect(dominantLanguage([{ start: 0, end: 1, text: 'hi', language: 'en' }, { start: 1, end: 9, text: '很长很长的一句话', language: 'zh' }])).toBe('zh');
    expect(sttLanguageHint('zh-Hans')).toBe('zh');
    expect(sttLanguageHint('en')).toBe('en');
    expect(sttLanguageHint('fr')).toBe('auto');
    expect(sttLanguageHint('auto')).toBe('auto');
    expect(sttUrl('https://rexapf.com/', 'en')).toBe('https://rexapf.com/v1/audio/transcriptions?language=en');
  });
  it('lỗi máy chủ', () => {
    const q = mapSttError(429, JSON.stringify({ error: { code: 'daily_quota_exceeded', remaining_seconds: 0 } }), null);
    expect(q.fatal).toBe(true);
    expect(q.error).toMatch(/Hết phút/);
    expect(mapSttError(429, JSON.stringify({ error: { code: 'busy' } }), '2')).toMatchObject({ fatal: false, retryAfter: 2 });
    expect(mapSttError(503, JSON.stringify({ error: { code: 'model_preparing' } }), null)).toMatchObject({ fatal: false });
    expect(mapSttError(503, JSON.stringify({ error: { code: 'disabled' } }), null)).toMatchObject({ fatal: true });
    expect(mapSttError(401, '', null).fatal).toBe(true);
  });
});
