/**
 * Tải audio của MP4 progressive qua HTTP Range mà không tải phần video:
 * đọc moov → bảng mẫu AAC → xin đúng các đoạn byte audio (multi-range) → ADTS.
 * CDN không hỗ trợ multi-range thì tải một khoảng liền (có cả video xen giữa).
 */
import { audioRuns, ByteStore, locateMoov, parseAacTrack, parseMultipartByteranges, samplesInRange, toAdts, type AacTrack } from './mp4.ts';

const HEAD_BYTES = 512 * 1024;
/** Gộp hai đoạn audio nếu khoảng video xen giữa nhỏ hơn ngần này byte (bớt số range). */
const MERGE_GAP = 2048;
/** Độ dài tối đa header Range mỗi request. */
const MAX_RANGE_HEADER = 3800;
const PARALLEL = 4;

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

async function getRange(fetchFn: FetchFn, url: string, a: number, b: number, signal?: AbortSignal): Promise<{ data: Uint8Array; total: number }> {
  const r = await fetchFn(url, { headers: { Range: `bytes=${a}-${b}` }, credentials: 'omit', signal });
  if (r.status !== 206) {
    r.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${r.status}`);
  }
  const total = Number(r.headers.get('content-range')?.split('/')[1] ?? 0);
  return { data: new Uint8Array(await r.arrayBuffer()), total };
}

/** Gộp các đoạn gần nhau, rồi chia thành nhóm vừa một header Range. */
export function planRangeRequests(runs: Array<[number, number]>, mergeGap = MERGE_GAP, maxHeader = MAX_RANGE_HEADER): Array<Array<[number, number]>> {
  const merged: Array<[number, number]> = [];
  for (const [a, b] of runs) {
    const last = merged[merged.length - 1];
    if (last && a - last[1] <= mergeGap) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const groups: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  let len = 6;
  for (const r of merged) {
    const add = `${r[0]}-${r[1] - 1}`.length + 1;
    if (cur.length && len + add > maxHeader) {
      groups.push(cur);
      cur = [];
      len = 6;
    }
    cur.push(r);
    len += add;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

export class Mp4AudioSource {
  track!: AacTrack;
  /** URL hỗ trợ multi-range (null = chưa thử, false = không có). */
  private multiUrl: string | null | false = null;
  private urls: string[];
  private fetchFn: FetchFn;
  constructor(urls: string[], fetchFn: FetchFn = (u, i) => fetch(u, i)) {
    this.urls = urls;
    this.fetchFn = fetchFn;
  }

  get duration() {
    return this.track.duration;
  }

  /** Đọc moov (thường ở đầu file với video XHS). */
  async open(): Promise<void> {
    let lastErr: unknown = null;
    for (const url of this.urls) {
      try {
        const head = await getRange(this.fetchFn, url, 0, HEAD_BYTES - 1);
        let loc = locateMoov(head.data);
        if (!loc) throw new Error('không phải MP4');
        let moov: Uint8Array;
        if (loc.size && loc.start + loc.size <= head.data.length) moov = head.data.subarray(loc.start, loc.start + loc.size);
        else {
          if (!loc.size) {
            // moov sau mdat: đọc header hộp tại vị trí đó.
            const h = await getRange(this.fetchFn, url, loc.start, loc.start + 15);
            const v = new DataView(h.data.buffer, h.data.byteOffset, h.data.byteLength);
            let size = v.getUint32(0);
            if (size === 1) size = Number(v.getBigUint64(8));
            loc = { start: loc.start, size };
          }
          moov = (await getRange(this.fetchFn, url, loc.start, loc.start + loc.size - 1)).data;
        }
        const track = parseAacTrack(moov);
        if (!track) throw new Error('video không có audio AAC');
        this.track = track;
        // URL đọc được moov lên đầu danh sách.
        this.urls = [url, ...this.urls.filter((u) => u !== url)];
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Không tải được video');
  }

  /** Tải các nhóm range bằng multi-range trên `url` (song song); false nếu máy chủ không hỗ trợ. */
  private async tryMulti(url: string, groups: Array<Array<[number, number]>>, store: ByteStore): Promise<boolean> {
    const one = async (g: Array<[number, number]>) => {
      const ctl = new AbortController();
      const r = await this.fetchFn(url, {
        headers: { Range: `bytes=${g.map(([a, b]) => `${a}-${b - 1}`).join(',')}` },
        credentials: 'omit',
        signal: ctl.signal,
      }).catch(() => null);
      if (!r || r.status !== 206) {
        ctl.abort(); // 200 = cả file: hủy ngay
        return false;
      }
      const type = r.headers.get('content-type') ?? '';
      const boundary = type.match(/boundary=("?)([^";]+)\1/i)?.[2];
      const body = new Uint8Array(await r.arrayBuffer());
      if (boundary) for (const p of parseMultipartByteranges(body, boundary)) store.add(p.start, p.data);
      else {
        const m = r.headers.get('content-range')?.match(/bytes (\d+)-/);
        if (!m) return false;
        store.add(Number(m[1]), body);
      }
      return true;
    };
    // Nhóm đầu kiểm tra máy chủ có hỗ trợ không, các nhóm sau tải song song.
    if (!(await one(groups[0]!))) return false;
    const rest = groups.slice(1);
    let k = 0;
    let ok = true;
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, rest.length) }, async () => {
        while (ok && k < rest.length) ok = (await one(rest[k++]!)) && ok;
      }),
    );
    return ok;
  }

  /** Audio trong [t0, t1) → ADTS (để decodeAudioData) và thời điểm bắt đầu thật của mẫu đầu. */
  async load(t0: number, t1: number): Promise<{ adts: Uint8Array<ArrayBuffer>; start: number }> {
    const [from, to] = samplesInRange(this.track, t0, t1);
    if (to <= from) return { adts: new Uint8Array(0), start: t0 };
    const store = new ByteStore();
    const runs = audioRuns(this.track, from, to);
    const groups = planRangeRequests(runs);
    let done = false;
    const candidates = this.multiUrl === false ? [] : this.multiUrl ? [this.multiUrl] : multiCandidates(this.urls);
    for (const url of candidates) {
      if (await this.tryMulti(url, groups, store).catch(() => false)) {
        this.multiUrl = url;
        done = true;
        break;
      }
    }
    if (!done) {
      if (this.multiUrl === null) this.multiUrl = false;
      // Một khoảng liền chứa đủ audio (kèm video xen giữa).
      const a = Math.min(...runs.map((r) => r[0]));
      const b = Math.max(...runs.map((r) => r[1]));
      let lastErr: unknown = null;
      for (const url of this.urls) {
        try {
          store.add(a, (await getRange(this.fetchFn, url, a, b - 1)).data);
          done = true;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!done) throw lastErr instanceof Error ? lastErr : new Error('Không tải được audio');
    }
    return { adts: toAdts(this.track, (o, s) => store.read(o, s), from, to), start: this.track.times[from]! };
  }
}

/**
 * CDN thử multi-range: các URL đã có, thêm cùng đường dẫn trên sns-video-bd.xhscdn.com
 * (CDN rednotecdn trả 416/200 cho multi-range, CDN xhscdn hỗ trợ và cho phép CORS *).
 */
export function multiCandidates(urls: string[]): string[] {
  const out = new Set<string>();
  for (const u of urls) {
    try {
      const x = new URL(u);
      if (x.pathname.startsWith('/stream/') && !x.hostname.endsWith('xhscdn.com')) out.add(`https://sns-video-bd.xhscdn.com${x.pathname}`);
    } catch {
      /* bỏ qua */
    }
  }
  for (const u of urls) out.add(u);
  return [...out];
}
