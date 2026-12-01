/**
 * Douyin (抖音): đọc thông tin video (aweme) từ phản hồi API web (snake_case) hoặc
 * dữ liệu SSR của trang (camelCase), không cần đăng nhập.
 */

export interface DouyinAudio {
  /** URL (chính + dự phòng) của luồng audio DASH (fMP4, có sidx). */
  urls: string[];
  size: number;
  bitrate: number;
  /** Byte cuối của sidx (từ index_range), để tải phần đầu vừa đủ. */
  indexEnd: number;
}

export interface DouyinAweme {
  awemeId: string;
  title: string;
  /** Giây. */
  duration: number;
  /** Luồng audio riêng, bitrate tăng dần. */
  audio: DouyinAudio[];
  /** MP4 progressive (có cả audio) — dùng khi không có luồng audio riêng; nhỏ nhất trước. */
  mp4: Array<{ urls: string[]; size: number }>;
}

export const isDouyinHost = (host: string) => /(^|\.)douyin\.com$/.test(host);

/** Mã video từ URL trang: /video/<id>, ?modal_id=<id> (popup trên feed / tìm kiếm / trang cá nhân). */
export function douyinIdFromUrl(href: string): string | null {
  try {
    const u = new URL(href);
    const m = u.pathname.match(/^\/(?:video|note)\/(\d{8,})/);
    if (m) return m[1]!;
    const q = u.searchParams.get('modal_id') ?? u.searchParams.get('vid');
    return q && /^\d{8,}$/.test(q) ? q : null;
  } catch {
    return null;
  }
}

const pick = (o: any, ...keys: string[]) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
};
const https = (u: string) => u.replace(/^http:\/\//, 'https://');

/** url_list của API ({main_url, backup_url, fallback_url} hoặc mảng chuỗi) / SSR ([{src}]) → mảng URL. */
function urlsOf(x: any): string[] {
  const out: string[] = [];
  const add = (u: unknown) => {
    if (typeof u === 'string' && /^https?:\/\//.test(u)) out.push(https(u));
  };
  if (Array.isArray(x)) for (const it of x) add(typeof it === 'string' ? it : it?.src);
  else if (x && typeof x === 'object') {
    add(x.main_url);
    add(x.backup_url);
    add(x.fallback_url);
  }
  // fallback /aweme/v1/play/ của www.douyin.com chuyển hướng (cần cookie) → để cuối.
  const cdn = out.filter((u) => !/\/aweme\/v\d\/play\//.test(u));
  return [...new Set([...cdn, ...out.filter((u) => !cdn.includes(u))])];
}

function rangeEnd(r: unknown): number {
  const m = typeof r === 'string' ? r.match(/^(\d+)-(\d+)$/) : null;
  return m ? Number(m[2]) : 0;
}

/** Object aweme (API hoặc SSR) → DouyinAweme; null nếu không có luồng phát được. */
export function extractDouyinAweme(a: any): DouyinAweme | null {
  if (!a || typeof a !== 'object') return null;
  const id = String(pick(a, 'aweme_id', 'awemeId') ?? '');
  const v = a.video;
  if (!/^\d{8,}$/.test(id) || !v || typeof v !== 'object') return null;

  const audio: DouyinAudio[] = [];
  for (const it of pick(v, 'bit_rate_audio', 'bitRateAudioList') ?? []) {
    const meta = it?.audio_meta ?? it;
    const urls = urlsOf(pick(meta, 'url_list', 'urlList'));
    if (!urls.length) continue;
    let indexEnd = rangeEnd(pick(meta, 'indexRange', 'index_range'));
    if (!indexEnd && typeof meta?.sub_info === 'string') {
      try {
        indexEnd = rangeEnd(JSON.parse(meta.sub_info)?.base_range_info?.index_range);
      } catch {
        /* bỏ qua */
      }
    }
    audio.push({ urls, size: Number(meta.size) || 0, bitrate: Number(meta.bitrate) || Infinity, indexEnd });
  }
  audio.sort((x, y) => x.bitrate - y.bitrate);

  const mp4: DouyinAweme['mp4'] = [];
  for (const b of pick(v, 'bit_rate', 'bitRateList') ?? []) {
    if (String(pick(b, 'format', 'videoFormat') ?? '') !== 'mp4') continue;
    const pa = pick(b, 'play_addr', 'playAddr');
    const urls = urlsOf(Array.isArray(pa) ? pa : pa?.url_list);
    if (urls.length) mp4.push({ urls, size: Number(pick(pa, 'data_size') ?? pick(b, 'dataSize') ?? 0) || Infinity });
  }
  mp4.sort((x, y) => x.size - y.size);

  if (!audio.length && !mp4.length) return null;
  const ms = Number(pick(v, 'duration') ?? pick(a, 'duration') ?? 0);
  const title = String(pick(a, 'desc', 'caption', 'preview_title') ?? '').trim();
  return { awemeId: id, title, duration: ms > 1000 ? ms / 1000 : ms, audio, mp4 };
}

/** Tìm mọi aweme trong một phản hồi JSON (aweme_list, aweme_detail, cards, data[].aweme_info…). */
export function collectDouyinAwemes(root: unknown, out: DouyinAweme[] = [], depth = 0): DouyinAweme[] {
  if (!root || typeof root !== 'object' || depth > 8) return out;
  if (Array.isArray(root)) {
    for (const x of root) collectDouyinAwemes(x, out, depth + 1);
    return out;
  }
  const o = root as any;
  if ((o.aweme_id || o.awemeId) && o.video) {
    const a = extractDouyinAweme(o);
    if (a) out.push(a);
    return out;
  }
  for (const k of Object.keys(o)) {
    const x = o[k];
    if (x && typeof x === 'object') collectDouyinAwemes(x, out, depth + 1);
    else if (typeof x === 'string' && x.length > 200 && x[0] === '{' && /"aweme_?[iI]d"/.test(x)) {
      // vài API bọc aweme trong chuỗi JSON
      try {
        collectDouyinAwemes(JSON.parse(x), out, depth + 1);
      } catch {
        /* bỏ qua */
      }
    }
  }
  return out;
}
