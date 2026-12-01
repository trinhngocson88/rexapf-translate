import { describe, expect, it } from 'vitest';
import { DashAudioSource, parseSidx, topBoxes } from '../src/shared/dash.ts';
import { collectDouyinAwemes, douyinIdFromUrl, extractDouyinAweme } from '../src/shared/douyin.ts';

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type: string, ...body: number[][]) => {
  const b = body.flat();
  return [...u32(b.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...b];
};

describe('douyin: mã video từ URL', () => {
  it('/video/<id>, ?modal_id=, ?vid=', () => {
    expect(douyinIdFromUrl('https://www.douyin.com/video/7709814802293558566')).toBe('7709814802293558566');
    expect(douyinIdFromUrl('https://www.douyin.com/jingxuan?modal_id=7710613053808659738')).toBe('7710613053808659738');
    expect(douyinIdFromUrl('https://www.douyin.com/?recommend=1&vid=7710613053808659738')).toBe('7710613053808659738');
    expect(douyinIdFromUrl('https://www.douyin.com/jingxuan')).toBeNull();
    expect(douyinIdFromUrl('https://www.douyin.com/user/MS4wLjAB')).toBeNull();
  });
});

const apiAweme = {
  aweme_id: '7710613053808659738',
  desc: '模范标兵 #灭霸',
  video: {
    duration: 237467,
    bit_rate_audio: [
      {
        audio_meta: {
          bitrate: 193531,
          size: 5918111,
          url_list: { main_url: 'https://v5-hl.zjcdn.com/a/hi/', backup_url: 'https://v5-dy.zjcdn.com/a/hi/', fallback_url: 'https://www.douyin.com/aweme/v1/play/?video_id=x' },
          sub_info: JSON.stringify({ base_range_info: { index_range: '866-1353', init_range: '0-865' } }),
        },
      },
      { audio_meta: { bitrate: 49561, size: 1471015, url_list: { main_url: 'http://v5-hl.zjcdn.com/a/lo/' } } },
    ],
    bit_rate: [
      { format: 'dash', play_addr: { data_size: 10, url_list: ['https://v/dash'] } },
      { format: 'mp4', play_addr: { data_size: 51307798, url_list: ['https://v/big.mp4'] } },
      { format: 'mp4', play_addr: { data_size: 37855438, url_list: ['https://v/small.mp4', 'https://v2/small.mp4'] } },
    ],
  },
};

describe('douyin: đọc aweme', () => {
  it('API (snake_case): audio bitrate thấp trước, bỏ fallback lên cuối, index_range trong sub_info, mp4 nhỏ trước', () => {
    const a = extractDouyinAweme(apiAweme)!;
    expect(a.awemeId).toBe('7710613053808659738');
    expect(a.duration).toBeCloseTo(237.467);
    expect(a.audio.map((x) => x.bitrate)).toEqual([49561, 193531]);
    expect(a.audio[0]!.urls).toEqual(['https://v5-hl.zjcdn.com/a/lo/']);
    expect(a.audio[1]!.urls.at(-1)).toContain('/aweme/v1/play/');
    expect(a.audio[1]!.indexEnd).toBe(1353);
    expect(a.mp4.map((m) => m.urls[0])).toEqual(['https://v/small.mp4', 'https://v/big.mp4']);
  });

  it('SSR (camelCase): bitRateAudioList + urlList [{src}] + indexRange', () => {
    const a = extractDouyinAweme({
      awemeId: '7710613053808659738',
      desc: 'x',
      video: {
        duration: 237467,
        bitRateAudioList: [{ bitrate: 49561, size: '1471015', indexRange: '866-1353', urlList: [{ src: 'https://a/1' }, { src: 'https://a/2' }] }],
        bitRateList: [{ videoFormat: 'mp4', dataSize: 5, playAddr: [{ src: 'https://m/1' }] }],
      },
    })!;
    expect(a.audio).toEqual([{ urls: ['https://a/1', 'https://a/2'], size: 1471015, bitrate: 49561, indexEnd: 1353 }]);
    expect(a.mp4).toEqual([{ urls: ['https://m/1'], size: 5 }]);
  });

  it('bỏ aweme không có luồng (live, ảnh); tìm trong aweme_list / aweme_detail lồng nhau', () => {
    expect(extractDouyinAweme({ aweme_id: '7713884079057275675', video: { duration: 0 } })).toBeNull();
    const found = collectDouyinAwemes({ aweme_list: [apiAweme, { aweme_id: '7713884079057275675', video: {} }], data: [{ aweme_info: { ...apiAweme, aweme_id: '7700000000000000001' } }] });
    expect(found.map((a) => a.awemeId)).toEqual(['7710613053808659738', '7700000000000000001']);
  });
});

// ---------- fMP4 DASH tổng hợp: ftyp + moov + sidx + (moof+mdat)×3 ----------
function buildDash() {
  const ftyp = box('ftyp', [...'dash'].map((c) => c.charCodeAt(0)), u32(0));
  const moov = box('moov', box('mvhd', u32(0)));
  const frag = (n: number, fill: number) => [...box('moof', u32(n)), ...box('mdat', Array.from({ length: n }, () => fill))];
  const frags = [frag(100, 1), frag(150, 2), frag(80, 3)];
  const ts = 44100;
  const durs = [5 * ts, 6 * ts, 2 * ts];
  const sidxBody = [0, 0, 0, 0, ...u32(1), ...u32(ts), ...u32(0), ...u32(0), 0, 0, 0, 3, ...frags.flatMap((f, i) => [...u32(f.length), ...u32(durs[i]!), ...u32(0x90000000)])];
  const sidx = box('sidx', sidxBody);
  const file = new Uint8Array([...ftyp, ...moov, ...sidx, ...frags.flat()]);
  return { file, initLen: ftyp.length + moov.length, sidxStart: ftyp.length + moov.length, sidxLen: sidx.length, frags };
}

function rangeServer(file: Uint8Array, log: string[] = [], deny = new Set<string>()) {
  return async (url: string, init?: RequestInit) => {
    const h = (init?.headers as Record<string, string>)?.Range ?? '';
    log.push(`${url} ${h}`);
    if (deny.has(url)) return new Response('no', { status: 403 });
    const m = h.match(/bytes=(\d+)-(\d+)/)!;
    const a = Number(m[1]);
    const b = Math.min(Number(m[2]), file.length - 1);
    return new Response(file.slice(a, b + 1), { status: 206, headers: { 'content-range': `bytes ${a}-${b}/${file.length}` } });
  };
}

describe('DASH audio (fMP4 + sidx)', () => {
  it('topBoxes + parseSidx: thời gian, offset từng fragment', () => {
    const d = buildDash();
    expect(topBoxes(d.file).map((b) => b.type)).toEqual(['ftyp', 'moov', 'sidx', 'moof', 'mdat', 'moof', 'mdat', 'moof', 'mdat']);
    const f = parseSidx(d.file.subarray(d.sidxStart, d.sidxStart + d.sidxLen), d.sidxStart);
    expect(f.map((x) => [x.start, x.duration])).toEqual([
      [0, 5],
      [5, 6],
      [11, 2],
    ]);
    expect(f[0]!.offset).toBe(d.sidxStart + d.sidxLen);
    expect(f[1]!.offset).toBe(f[0]!.offset + d.frags[0]!.length);
  });

  it('open + load: init (ftyp+moov, không có sidx) ghép với đúng byte fragment; URL lỗi → URL dự phòng', async () => {
    const d = buildDash();
    const log: string[] = [];
    const src = new DashAudioSource(['https://bad', 'https://ok'], rangeServer(d.file, log, new Set(['https://bad'])));
    await src.open();
    expect(src.duration).toBe(13);
    expect([...src.init]).toEqual([...d.file.subarray(0, d.initLen)]);
    const r = await src.load(1, 2);
    expect(r.start).toBe(5);
    expect([...r.bytes.subarray(d.initLen)]).toEqual([...d.frags[1]!, ...d.frags[2]!]);
    // Chỉ tải phần đầu + đúng đoạn fragment 1–2, không tải lại URL lỗi sau khi open.
    const okReqs = log.filter((l) => l.startsWith('https://ok'));
    expect(okReqs.at(-1)).toBe(`https://ok bytes=${src.fragments[1]!.offset}-${d.file.length - 1}`);
    expect(log.filter((l) => l.startsWith('https://bad'))).toHaveLength(1);
  });

  it('sidx dài hơn phần đầu đã tải → tải thêm đủ sidx', async () => {
    // 600 fragment × 12 byte ≈ 7 KB sidx đặt sau moov lớn 60 KB → vượt 64 KB đầu.
    const ftyp = box('ftyp', u32(0));
    const moov = box('moov', Array.from({ length: 60000 }, () => 0));
    const n = 600;
    const frags = Array.from({ length: n }, (_, i) => [...box('moof', u32(i)), ...box('mdat', [i & 255])]);
    const sidx = box('sidx', [0, 0, 0, 0, ...u32(1), ...u32(1000), ...u32(0), ...u32(0), 0, 0, ...[(n >> 8) & 255, n & 255], ...frags.flatMap((f) => [...u32(f.length), ...u32(1000), ...u32(0)])]);
    const file = new Uint8Array([...ftyp, ...moov, ...sidx, ...frags.flat()]);
    const src = new DashAudioSource(['https://ok'], rangeServer(file));
    await src.open();
    expect(src.fragments).toHaveLength(n);
    expect(src.duration).toBe(n);
  });
});
