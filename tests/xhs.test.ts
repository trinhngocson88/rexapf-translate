import { describe, expect, it } from 'vitest';
import { parseSrt } from '../src/shared/hls.ts';
import { audioRuns, ByteStore, locateMoov, parseAacTrack, parseMultipartByteranges, samplesInRange, toAdts } from '../src/shared/mp4.ts';
import { Mp4AudioSource, multiCandidates, planRangeRequests } from '../src/shared/mp4-fetch.ts';
import { extractXhsNote, pickXhsSubtitle, xhsNoteIdFromPath } from '../src/shared/xhs.ts';

// ---------- MP4 tổng hợp: video + audio AAC xen kẽ ----------
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
const box = (type: string, ...body: number[][]) => {
  const b = body.flat();
  return [...u32(b.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...b];
};
const full = (type: string, ...body: number[][]) => box(type, [0, 0, 0, 0], ...body);

/** 3 chunk: [video 3000B][audio 2 frame][video 50B][audio 1 frame]… */
function buildMp4() {
  const frames = Array.from({ length: 10 }, (_, i) => Array.from({ length: 20 + i }, () => i + 1));
  const chunks = [3, 3, 4]; // số mẫu audio mỗi chunk
  const ftyp = box('ftyp', [...'isom'].map((c) => c.charCodeAt(0)), u32(0));
  const mk = (offsets: number[]) => {
    const esds = full('esds', [0x03, 25, 0, 1, 0, 0x04, 17, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x05, 2, 0x12, 0x10, 0x06, 1, 2]);
    const mp4a = box('mp4a', [0, 0, 0, 0, 0, 0, 0, 1], u32(0), u32(0), u16(2), u16(16), u32(0), u16(44100), u16(0), esds);
    const stsd = full('stsd', u32(1), mp4a);
    const stts = full('stts', u32(1), u32(10), u32(1024));
    const stsc = full('stsc', u32(2), u32(1), u32(3), u32(1), u32(3), u32(4), u32(1));
    const stsz = full('stsz', u32(0), u32(10), ...frames.map((f) => u32(f.length)));
    const stco = full('stco', u32(3), ...offsets.map(u32));
    const stbl = box('stbl', stsd, stts, stsc, stsz, stco);
    const minf = box('minf', stbl);
    const hdlr = full('hdlr', u32(0), [...'soun'].map((c) => c.charCodeAt(0)), u32(0), u32(0), u32(0), [0]);
    const mdhd = full('mdhd', u32(0), u32(0), u32(44100), u32(10240), u32(0));
    return box('moov', box('trak', box('mdia', mdhd, hdlr, minf)));
  };
  const moovLen = mk([0, 0, 0]).length;
  const mdatStart = ftyp.length + moovLen + 8;
  const body: number[] = [];
  const offsets: number[] = [];
  let k = 0;
  for (const n of chunks) {
    body.push(...Array(3000).fill(0xee)); // video
    offsets.push(mdatStart + body.length);
    for (let j = 0; j < n; j++) body.push(...frames[k++]!);
  }
  const file = new Uint8Array([...ftyp, ...mk(offsets), ...u32(body.length + 8), ...[...'mdat'].map((c) => c.charCodeAt(0)), ...body]);
  return { file, frames };
}

describe('mp4', () => {
  const { file, frames } = buildMp4();
  const loc = locateMoov(file)!;
  const track = parseAacTrack(file.subarray(loc.start, loc.start + loc.size))!;

  it('đọc bảng mẫu AAC', () => {
    expect(track).toMatchObject({ objectType: 2, freqIndex: 4, channels: 2, sampleRate: 44100 });
    expect(track.sizes).toEqual(frames.map((f) => f.length));
    expect(track.duration).toBeCloseTo(10240 / 44100);
    expect(file[track.offsets[3]!]).toBe(4);
    expect(file[track.offsets[9]!]).toBe(10);
  });

  it('chọn mẫu theo thời gian và gộp byte audio liền nhau', () => {
    const [a, b] = samplesInRange(track, 0, 0.1);
    expect(a).toBe(0);
    expect(b).toBeGreaterThanOrEqual(4);
    const runs = audioRuns(track, 0, 10);
    expect(runs.length).toBe(3); // 3 chunk, video xen giữa
    expect(runs[0]![1] - runs[0]![0]).toBe(20 + 21 + 22);
  });

  it('đóng khung ADTS', () => {
    const adts = toAdts(track, (o, s) => file.subarray(o, o + s), 0, 10);
    expect(adts.length).toBe(frames.flat().length + 70);
    expect([adts[0], adts[1]]).toEqual([0xff, 0xf1]);
    const len = ((adts[3]! & 3) << 11) | (adts[4]! << 3) | (adts[5]! >> 5);
    expect(len).toBe(27);
    expect(adts[7]).toBe(1);
  });

  it('tách multipart/byteranges', () => {
    const enc = new TextEncoder();
    const parts = [
      enc.encode('\r\n--XB\r\nContent-Type: video/mp4\r\nContent-Range: bytes 10-12/100\r\n\r\n'),
      new Uint8Array([1, 2, 3]),
      enc.encode('\r\n--XB\r\nContent-Range: bytes 50-51/100\r\n\r\n'),
      new Uint8Array([9, 8]),
      enc.encode('\r\n--XB--\r\n'),
    ];
    const body = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) (body.set(p, o), (o += p.length));
    const r = parseMultipartByteranges(body, 'XB');
    expect(r.map((x) => [x.start, [...x.data]])).toEqual([
      [10, [1, 2, 3]],
      [50, [9, 8]],
    ]);
    const st = new ByteStore();
    r.forEach((x) => st.add(x.start, x.data));
    expect([...st.read(11, 2)!]).toEqual([2, 3]);
    expect(st.read(12, 2)).toBeNull();
  });

  it('chia nhóm range theo độ dài header', () => {
    const runs: Array<[number, number]> = Array.from({ length: 500 }, (_, i) => [i * 100000, i * 100000 + 500]);
    const groups = planRangeRequests(runs, 2048, 400);
    expect(groups.flat().length).toBe(500);
    for (const g of groups) expect(g.map(([a, b]) => `${a}-${b - 1}`).join(',').length).toBeLessThanOrEqual(400);
    expect(planRangeRequests([[0, 10], [100, 110]], 2048)).toEqual([[[0, 110]]]);
  });

  it('Mp4AudioSource: CDN không hỗ trợ multi-range → tải một khoảng liền', async () => {
    const reqs: string[] = [];
    const fake = async (_u: string, init?: RequestInit) => {
      const range = new Headers(init?.headers).get('range')!;
      reqs.push(range);
      if (range.includes(',')) return new Response(file, { status: 200 });
      const [, a, b] = range.match(/bytes=(\d+)-(\d*)/)!;
      const end = Math.min(file.length - 1, b ? +b : file.length - 1);
      return new Response(file.slice(+a!, end + 1), { status: 206, headers: { 'content-range': `bytes ${a}-${end}/${file.length}` } });
    };
    const src = new Mp4AudioSource(['https://sns-v11.rednotecdn.com/stream/a.mp4'], fake);
    await src.open();
    const r = await src.load(0, 1);
    expect(r.start).toBe(0);
    expect(r.adts.length).toBe(frames.flat().length + 70);
    expect(reqs.some((x) => x.includes(','))).toBe(true);
    // Đã biết không hỗ trợ → lần sau không thử lại.
    const n = reqs.length;
    await src.load(0, 1);
    expect(reqs.slice(n).some((x) => x.includes(','))).toBe(false);
  });

  it('thử thêm CDN xhscdn cho multi-range', () => {
    expect(multiCandidates(['https://sns-v11.rednotecdn.com/stream/1/a.mp4'])).toEqual([
      'https://sns-video-bd.xhscdn.com/stream/1/a.mp4',
      'https://sns-v11.rednotecdn.com/stream/1/a.mp4',
    ]);
  });
});

describe('xiaohongshu', () => {
  it('mã ghi chú từ URL', () => {
    expect(xhsNoteIdFromPath('/explore/68c636bd000000001d002bf3')).toBe('68c636bd000000001d002bf3');
    expect(xhsNoteIdFromPath('/discovery/item/68c636bd000000001d002bf3')).toBe('68c636bd000000001d002bf3');
    expect(xhsNoteIdFromPath('/user/profile/5f00aa/68c636bd000000001d002bf3')).toBe('68c636bd000000001d002bf3');
    expect(xhsNoteIdFromPath('/explore')).toBeNull();
  });

  const v2 = JSON.stringify({
    video: {
      subtitles: {
        source: [{ url: 'http://sns-subtitle-s8.rednotecdn.com/a.srt?sign=1', language: 'zh-CN' }],
        'en-US': [{ url: 'https://sns-subtitle-s8.rednotecdn.com/b.srt?sign=2', language: 'en-US' }],
      },
      opaque1: { videoLanguage: '["zh-CN"]', hasHumanVoice: 'true' },
    },
  });
  const raw = {
    _value: {
      noteId: 'n1',
      title: 'Tiêu đề',
      type: 'video',
      video: {
        capa: { duration: 104 },
        mediaV2: v2,
        media: {
          stream: {
            h264: [{ masterUrl: 'http://sns-v11.rednotecdn.com/big.mp4', backupUrls: ['http://sns-v27.rednotecdn.com/big.mp4'], size: 9000 }],
            h265: [{ masterUrl: 'http://sns-v11.rednotecdn.com/small.mp4', size: 3000, audioBitrate: 56000 }],
          },
        },
      },
    },
  };

  it('đọc thông tin video từ state (Vue ref)', () => {
    const n = extractXhsNote(raw)!;
    expect(n).toMatchObject({ noteId: 'n1', title: 'Tiêu đề', duration: 104, videoLanguage: 'zh-CN', hasVoice: true });
    expect(n.streams.map((s) => s.url)).toEqual(['https://sns-v11.rednotecdn.com/small.mp4', 'https://sns-v11.rednotecdn.com/big.mp4']);
    expect(n.streams[1]!.backups).toEqual(['https://sns-v27.rednotecdn.com/big.mp4']);
    expect(n.subtitles.map((s) => [s.key, s.language, s.url.slice(0, 8)])).toEqual([
      ['source', 'zh-CN', 'https://'],
      ['en-US', 'en-US', 'https://'],
    ]);
    expect(extractXhsNote({ noteId: 'x', type: 'normal' })).toBeNull();
  });

  it('chọn phụ đề', () => {
    const subs = extractXhsNote(raw)!.subtitles;
    const same = (a: string, b: string) => a.split('-')[0] === b.split('-')[0];
    expect(pickXhsSubtitle(subs, '', same)!.key).toBe('source');
    expect(pickXhsSubtitle(subs, 'en', same)!.key).toBe('en-US');
    expect(pickXhsSubtitle(subs, 'ja', same)!.key).toBe('source');
    expect(pickXhsSubtitle([], '', same)).toBeNull();
  });

  it('đọc SRT', () => {
    const srt = '\uFEFF1\r\n00:00:00,050 --> 00:00:06,240\r\n你好世界\r\n\r\n2\r\n00:01:02,500 --> 00:01:04,000\r\n第二句\r\n';
    const c = parseSrt(srt);
    expect(c.map((x) => [x.start, x.end, x.text])).toEqual([
      [0.05, 6.24, '你好世界'],
      [62.5, 64, '第二句'],
    ]);
  });
});
