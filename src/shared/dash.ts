/**
 * Luồng audio DASH dạng một file fMP4 (ftyp + moov + sidx + moof/mdat…), như audio của Douyin:
 * đọc sidx để biết thời gian/byte từng fragment, rồi chỉ tải các fragment cần (HTTP Range),
 * ghép với phần init (ftyp+moov) → decodeAudioData giải mã được.
 */
import type { FetchFn } from './mp4-fetch.ts';

export interface DashFragment {
  offset: number;
  size: number;
  start: number;
  duration: number;
}

export interface TopBox {
  type: string;
  start: number;
  size: number;
}

/** Các hộp cấp cao nhất trong phần đầu file (hộp cuối có thể chưa đủ byte). */
export function topBoxes(head: Uint8Array): TopBox[] {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const out: TopBox[] = [];
  let o = 0;
  while (o + 8 <= head.length) {
    let size = v.getUint32(o);
    const type = String.fromCharCode(...head.subarray(o + 4, o + 8));
    if (size === 1 && o + 16 <= head.length) size = Number(v.getBigUint64(o + 8));
    if (size < 8) break;
    out.push({ type, start: o, size });
    o += size;
  }
  return out;
}

/** Phân tích hộp sidx (byte của cả hộp, kể cả header) nằm ở vị trí `boxStart` trong file. */
export function parseSidx(box: Uint8Array, boxStart: number): DashFragment[] {
  const v = new DataView(box.buffer, box.byteOffset, box.byteLength);
  const size = v.getUint32(0);
  let p = 8;
  const version = v.getUint8(p);
  p += 4;
  p += 4; // reference_ID
  const timescale = v.getUint32(p);
  p += 4;
  let ept: number;
  let firstOffset: number;
  if (version === 0) {
    ept = v.getUint32(p);
    firstOffset = v.getUint32(p + 4);
    p += 8;
  } else {
    ept = Number(v.getBigUint64(p));
    firstOffset = Number(v.getBigUint64(p + 8));
    p += 16;
  }
  p += 2;
  const count = v.getUint16(p);
  p += 2;
  if (!timescale) throw new Error('sidx lỗi');
  const out: DashFragment[] = [];
  let off = boxStart + size + firstOffset;
  let t = ept;
  for (let i = 0; i < count; i++) {
    const ref = v.getUint32(p);
    const dur = v.getUint32(p + 4);
    p += 12;
    if (ref >>> 31) throw new Error('sidx phân cấp chưa hỗ trợ');
    const sz = ref & 0x7fffffff;
    out.push({ offset: off, size: sz, start: t / timescale, duration: dur / timescale });
    off += sz;
    t += dur;
  }
  return out;
}

const HEAD = 64 * 1024;

async function range(fetchFn: FetchFn, url: string, a: number, b: number): Promise<Uint8Array> {
  const r = await fetchFn(url, { headers: { Range: `bytes=${a}-${b}` }, credentials: 'omit' });
  if (r.status !== 206) {
    r.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${r.status}`);
  }
  return new Uint8Array(await r.arrayBuffer());
}

export class DashAudioSource {
  init!: Uint8Array;
  fragments: DashFragment[] = [];
  private urls: string[];
  private fetchFn: FetchFn;
  constructor(urls: string[], fetchFn: FetchFn = (u, i) => fetch(u, i)) {
    this.urls = urls;
    this.fetchFn = fetchFn;
  }

  get duration() {
    const f = this.fragments.at(-1);
    return f ? f.start + f.duration : 0;
  }

  /** Đọc init + sidx (thường nằm trong vài KB đầu). `indexEnd`: byte cuối của sidx nếu biết. */
  async open(indexEnd = 0): Promise<void> {
    let lastErr: unknown = null;
    for (const url of this.urls) {
      try {
        let head = await range(this.fetchFn, url, 0, Math.max(HEAD, indexEnd + 1) - 1);
        let boxes = topBoxes(head);
        let sidx = boxes.find((b) => b.type === 'sidx');
        if (!sidx) throw new Error('không thấy sidx');
        if (sidx.start + sidx.size > head.length) {
          head = await range(this.fetchFn, url, 0, sidx.start + sidx.size - 1);
          boxes = topBoxes(head);
          sidx = boxes.find((b) => b.type === 'sidx')!;
        }
        if (!boxes.some((b) => b.type === 'moov' && b.start < sidx!.start)) throw new Error('không thấy moov');
        // Phần init: ftyp + moov (mọi hộp trước sidx).
        this.init = head.slice(0, sidx.start);
        this.fragments = parseSidx(head.subarray(sidx.start, sidx.start + sidx.size), sidx.start);
        if (!this.fragments.length) throw new Error('sidx rỗng');
        this.urls = [url, ...this.urls.filter((u) => u !== url)];
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Không tải được audio');
  }

  /** Tải các fragment liền nhau [i0, i1] → byte init + fragment, giải mã được bằng decodeAudioData. */
  async load(i0: number, i1: number): Promise<{ bytes: Uint8Array<ArrayBuffer>; start: number }> {
    const a = this.fragments[i0]!;
    const b = this.fragments[i1]!;
    let lastErr: unknown = null;
    for (const url of this.urls) {
      try {
        const data = await range(this.fetchFn, url, a.offset, b.offset + b.size - 1);
        const bytes = new Uint8Array(this.init.length + data.length);
        bytes.set(this.init);
        bytes.set(data, this.init.length);
        return { bytes, start: a.start };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Không tải được audio');
  }
}
