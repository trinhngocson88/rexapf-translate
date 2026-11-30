/**
 * Đọc bảng mẫu audio AAC từ MP4 progressive (video Xiaohongshu: audio + video xen kẽ trong 1 file),
 * để chỉ tải đoạn byte theo thời gian rồi đóng khung ADTS → decodeAudioData giải mã được từng phần.
 */

export interface AacTrack {
  /** AudioSpecificConfig: object type, chỉ số tần số, số kênh. */
  objectType: number;
  freqIndex: number;
  channels: number;
  sampleRate: number;
  /** Mẫu (frame AAC) theo thứ tự thời gian. */
  offsets: number[];
  sizes: number[];
  /** Thời điểm bắt đầu mỗi mẫu (giây). */
  times: number[];
  duration: number;
}

interface Box {
  type: string;
  start: number; // đầu nội dung (sau header)
  end: number;
}

function* boxes(v: DataView, start: number, end: number): Generator<Box> {
  let o = start;
  while (o + 8 <= end) {
    let size = v.getUint32(o);
    const type = String.fromCharCode(v.getUint8(o + 4), v.getUint8(o + 5), v.getUint8(o + 6), v.getUint8(o + 7));
    let head = 8;
    if (size === 1) {
      size = Number(v.getBigUint64(o + 8));
      head = 16;
    } else if (size === 0) size = end - o;
    if (size < head) return;
    yield { type, start: o + head, end: Math.min(o + size, end) };
    o += size;
  }
}

function child(v: DataView, b: Box, ...path: string[]): Box | null {
  let cur: Box | null = b;
  for (const p of path) {
    let next: Box | null = null;
    for (const c of boxes(v, cur!.start, cur!.end))
      if (c.type === p) {
        next = c;
        break;
      }
    if (!next) return null;
    cur = next;
  }
  return cur;
}

/**
 * Vị trí hộp `moov` trong vài trăm KB đầu file (byte đã có). Trả `need` nếu moov dài hơn phần đã tải,
 * `atEnd` nếu moov nằm sau mdat (cần tải đuôi file).
 */
export function locateMoov(head: Uint8Array): { start: number; size: number } | null {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let o = 0;
  while (o + 8 <= head.length) {
    let size = v.getUint32(o);
    const type = String.fromCharCode(...head.subarray(o + 4, o + 8));
    if (size === 1 && o + 16 <= head.length) size = Number(v.getBigUint64(o + 8));
    if (type === 'moov') return { start: o, size };
    if (size < 8) return null;
    o += size;
  }
  return { start: o, size: 0 }; // moov ở sau vị trí o (sau mdat)
}

/** Phân tích hộp moov (truyền đúng byte của moov, kể cả header) → track AAC đầu tiên. */
export function parseAacTrack(moov: Uint8Array): AacTrack | null {
  const v = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const root = [...boxes(v, 0, moov.length)].find((b) => b.type === 'moov');
  if (!root) return null;
  for (const trak of boxes(v, root.start, root.end)) {
    if (trak.type !== 'trak') continue;
    const hdlr = child(v, trak, 'mdia', 'hdlr');
    if (!hdlr || String.fromCharCode(...moov.subarray(hdlr.start + 8, hdlr.start + 12)) !== 'soun') continue;
    const mdhd = child(v, trak, 'mdia', 'mdhd')!;
    const ver = v.getUint8(mdhd.start);
    const timescale = v.getUint32(mdhd.start + (ver ? 20 : 12));
    const stbl = child(v, trak, 'mdia', 'minf', 'stbl');
    if (!stbl) continue;
    const stsd = child(v, stbl, 'stsd');
    if (!stsd) continue;
    // stsd: 8 byte (version/flags + count) → entry mp4a: 8 header + 28 AudioSampleEntry → esds
    const entry = [...boxes(v, stsd.start + 8, stsd.end)][0];
    if (!entry || entry.type !== 'mp4a') continue;
    const esds = [...boxes(v, entry.start + 28, entry.end)].find((b) => b.type === 'esds');
    if (!esds) continue;
    const asc = findDecoderConfig(moov.subarray(esds.start + 4, esds.end));
    if (!asc || asc.length < 2) continue;
    const objectType = asc[0]! >> 3;
    const freqIndex = ((asc[0]! & 7) << 1) | (asc[1]! >> 7);
    const channels = (asc[1]! >> 3) & 15;
    const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

    const stsz = child(v, stbl, 'stsz');
    const stsc = child(v, stbl, 'stsc');
    const stts = child(v, stbl, 'stts');
    const stco = child(v, stbl, 'stco');
    const co64 = child(v, stbl, 'co64');
    if (!stsz || !stsc || !stts || (!stco && !co64)) continue;

    const fixed = v.getUint32(stsz.start + 4);
    const count = v.getUint32(stsz.start + 8);
    const sizes = new Array<number>(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || v.getUint32(stsz.start + 12 + 4 * i);

    const co = (stco ?? co64)!;
    const nChunks = v.getUint32(co.start + 4);
    const chunkOff = new Array<number>(nChunks);
    for (let i = 0; i < nChunks; i++) chunkOff[i] = stco ? v.getUint32(co.start + 8 + 4 * i) : Number(v.getBigUint64(co.start + 8 + 8 * i));

    const nsc = v.getUint32(stsc.start + 4);
    const runs = Array.from({ length: nsc }, (_, i) => ({
      first: v.getUint32(stsc.start + 8 + 12 * i), // chỉ số chunk bắt đầu từ 1
      per: v.getUint32(stsc.start + 12 + 12 * i),
    }));
    const offsets = new Array<number>(count);
    let s = 0;
    for (let r = 0; r < runs.length && s < count; r++) {
      const last = r + 1 < runs.length ? runs[r + 1]!.first - 1 : nChunks;
      for (let c = runs[r]!.first; c <= last && s < count; c++) {
        let o = chunkOff[c - 1]!;
        for (let k = 0; k < runs[r]!.per && s < count; k++, s++) {
          offsets[s] = o;
          o += sizes[s]!;
        }
      }
    }
    if (s < count) return null;

    const times = new Array<number>(count);
    const nts = v.getUint32(stts.start + 4);
    let t = 0;
    s = 0;
    for (let i = 0; i < nts; i++) {
      const n = v.getUint32(stts.start + 8 + 8 * i);
      const d = v.getUint32(stts.start + 12 + 8 * i);
      for (let k = 0; k < n && s < count; k++, s++) {
        times[s] = t / timescale;
        t += d;
      }
    }
    for (; s < count; s++) times[s] = t / timescale;
    return { objectType, freqIndex, channels, sampleRate: RATES[freqIndex] ?? 44100, offsets, sizes, times, duration: t / timescale };
  }
  return null;
}

/** Tìm DecoderSpecificInfo (tag 0x05) trong ES_Descriptor. */
function findDecoderConfig(d: Uint8Array): Uint8Array | null {
  let o = 0;
  const readLen = () => {
    let len = 0;
    for (let k = 0; k < 4; k++) {
      const b = d[o++]!;
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return len;
  };
  while (o < d.length) {
    const tag = d[o++]!;
    const len = readLen();
    if (tag === 0x03) {
      const flags = d[o + 2]!;
      o += 3;
      if (flags & 0x80) o += 2;
      if (flags & 0x40) o += 1 + d[o]!;
      if (flags & 0x20) o += 2;
    } else if (tag === 0x04) o += 13;
    else if (tag === 0x05) return d.subarray(o, o + len);
    else o += len;
  }
  return null;
}

/** Chỉ số mẫu [from, to) nằm trong khoảng thời gian [t0, t1). */
export function samplesInRange(track: AacTrack, t0: number, t1: number): [number, number] {
  const lower = (t: number) => {
    let lo = 0;
    let hi = track.times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (track.times[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return [lower(t0), lower(t1)];
}

/** Khoảng byte [start, end) chứa các mẫu [from, to) (gồm cả video xen giữa). */
export function byteSpan(track: AacTrack, from: number, to: number): [number, number] {
  let a = Infinity;
  let b = 0;
  for (let i = from; i < to; i++) {
    a = Math.min(a, track.offsets[i]!);
    b = Math.max(b, track.offsets[i]! + track.sizes[i]!);
  }
  return [a === Infinity ? 0 : a, b];
}

/** Các đoạn byte liền nhau [start, end) chứa mẫu [from, to) — chỉ audio, bỏ video xen giữa. */
export function audioRuns(track: AacTrack, from: number, to: number): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  for (let i = from; i < to; i++) {
    const a = track.offsets[i]!;
    const b = a + track.sizes[i]!;
    const last = runs[runs.length - 1];
    if (last && a === last[1]) last[1] = b;
    else runs.push([a, b]);
  }
  return runs;
}

/** Đoạn byte đã tải: tra cứu theo offset tuyệt đối trong file. */
export class ByteStore {
  private parts: Array<{ start: number; data: Uint8Array }> = [];
  add(start: number, data: Uint8Array) {
    this.parts.push({ start, data });
  }
  read(off: number, size: number): Uint8Array | null {
    for (const p of this.parts) if (off >= p.start && off + size <= p.start + p.data.length) return p.data.subarray(off - p.start, off - p.start + size);
    return null;
  }
}

/** Tách phản hồi multipart/byteranges → các đoạn {start, data}. */
export function parseMultipartByteranges(body: Uint8Array, boundary: string): Array<{ start: number; data: Uint8Array }> {
  const out: Array<{ start: number; data: Uint8Array }> = [];
  const dec = new TextDecoder('latin1');
  const marker = new TextEncoder().encode(`--${boundary}`);
  const find = (from: number) => {
    outer: for (let i = from; i <= body.length - marker.length; i++) {
      for (let k = 0; k < marker.length; k++) if (body[i + k] !== marker[k]) continue outer;
      return i;
    }
    return -1;
  };
  let i = find(0);
  while (i >= 0) {
    const hStart = i + marker.length;
    if (body[hStart] === 45 && body[hStart + 1] === 45) break; // --boundary-- kết thúc
    // Header kết thúc bằng dòng trống (CRLF CRLF).
    let hEnd = -1;
    for (let k = hStart; k < body.length - 3; k++)
      if (body[k] === 13 && body[k + 1] === 10 && body[k + 2] === 13 && body[k + 3] === 10) {
        hEnd = k;
        break;
      }
    if (hEnd < 0) break;
    const m = dec.decode(body.subarray(hStart, hEnd)).match(/content-range:\s*bytes\s+(\d+)-(\d+)/i);
    if (!m) break;
    const start = Number(m[1]);
    const len = Number(m[2]) - start + 1;
    const dStart = hEnd + 4;
    out.push({ start, data: body.subarray(dStart, dStart + len) });
    i = find(dStart + len);
  }
  return out;
}

/** Ghép các frame AAC [from, to) thành luồng ADTS (decodeAudioData giải mã được từng phần). */
export function toAdts(track: AacTrack, read: (off: number, size: number) => Uint8Array | null, from: number, to: number): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (let i = from; i < to; i++) total += 7 + track.sizes[i]!;
  const out = new Uint8Array(total);
  let o = 0;
  // HE-AAC (SBR/PS) không khai được trong ADTS: ghi AAC-LC ở tần số lõi (đủ cho nhận dạng 16 kHz).
  const aot = track.objectType === 5 || track.objectType === 29 ? 2 : track.objectType;
  const profile = Math.max(0, aot - 1) & 3;
  for (let i = from; i < to; i++) {
    const size = track.sizes[i]!;
    const frame = read(track.offsets[i]!, size);
    if (!frame) continue; // thiếu byte: bỏ frame (lệch < 50 ms)
    const len = size + 7;
    out[o] = 0xff;
    out[o + 1] = 0xf1; // MPEG-4, không CRC
    out[o + 2] = (profile << 6) | (track.freqIndex << 2) | ((track.channels >> 2) & 1);
    out[o + 3] = ((track.channels & 3) << 6) | ((len >> 11) & 3);
    out[o + 4] = (len >> 3) & 0xff;
    out[o + 5] = ((len & 7) << 5) | 0x1f;
    out[o + 6] = 0xfc;
    out.set(frame, o + 7);
    o += len;
  }
  return out.slice(0, o);
}
