/**
 * Xiaohongshu / rednote: đọc thông tin video của một ghi chú (note) từ dữ liệu trang
 * (window.__INITIAL_STATE__ hoặc phản hồi API feed), không cần đăng nhập.
 */

export interface XhsSubtitle {
  /** Khóa trong mediaV2.video.subtitles: 'source' (ngôn ngữ gốc), 'zh-CN', 'en-US'… */
  key: string;
  language: string;
  url: string;
}

export interface XhsStream {
  url: string;
  backups: string[];
  size: number;
  audioBitrate: number;
}

export interface XhsNote {
  noteId: string;
  title: string;
  duration: number;
  /** Ngôn ngữ lời nói XHS nhận ra (vd 'zh-CN'), nếu có. */
  videoLanguage: string | null;
  /** XHS phân tích audio: false = không có giọng người (bỏ qua nhận dạng). */
  hasVoice: boolean | null;
  subtitles: XhsSubtitle[];
  streams: XhsStream[];
}

/** Hostname trang Xiaohongshu / rednote. */
export const isXhsHost = (host: string) => /(^|\.)(xiaohongshu|rednote)\.com$/.test(host);
/** CDN video/phụ đề của Xiaohongshu (cho phép CORS *). */
export const isXhsCdn = (host: string) => /(^|\.)(xhscdn|rednotecdn|xiaohongshu|rednote)\.com$/.test(host);

/** Mã ghi chú từ URL trang: /explore/<id>, /discovery/item/<id>, /user/profile/<uid>/<id>. */
export function xhsNoteIdFromPath(path: string): string | null {
  const m = path.match(/\/(?:explore|discovery\/item|user\/profile\/[0-9a-f]+)\/([0-9a-f]{24})(?:[/?#]|$)/);
  return m ? m[1]! : null;
}

/** Bỏ lớp Vue ref (`_value`/`value`) của state. */
export function unref(x: any): any {
  if (x && typeof x === 'object' && !Array.isArray(x)) {
    if ('_value' in x) return x._value;
    if ('__v_isRef' in x && 'value' in x) return x.value;
  }
  return x;
}

const pick = (o: any, ...keys: string[]) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};
const https = (u: string) => u.replace(/^http:\/\//, 'https://');

/** Từ object note (camelCase của state, hoặc snake_case của API) → XhsNote; null nếu không phải video. */
export function extractXhsNote(raw: any, noteId?: string): XhsNote | null {
  const note = unref(raw);
  if (!note || typeof note !== 'object') return null;
  const video = pick(note, 'video');
  if (!video) return null;
  const id = String(pick(note, 'noteId', 'note_id', 'id') ?? noteId ?? '');

  let v2: any = pick(video, 'mediaV2', 'media_v2');
  if (typeof v2 === 'string') {
    try {
      v2 = JSON.parse(v2);
    } catch {
      v2 = null;
    }
  }
  const v2video = v2?.video ?? {};
  const opaque = v2video.opaque1 ?? {};
  let videoLanguage: string | null = null;
  try {
    const l = JSON.parse(opaque.videoLanguage ?? '[]');
    if (Array.isArray(l) && typeof l[0] === 'string') videoLanguage = l[0];
  } catch {
    /* bỏ qua */
  }

  const subtitles: XhsSubtitle[] = [];
  const subs = v2video.subtitles ?? pick(pick(video, 'media') ?? {}, 'subtitles') ?? {};
  for (const [key, list] of Object.entries<any>(subs)) {
    for (const s of Array.isArray(list) ? list : []) {
      const url = typeof s?.url === 'string' ? s.url : '';
      if (url) subtitles.push({ key, language: String(s.language ?? key), url: https(url) });
    }
  }

  const streams: XhsStream[] = [];
  const add = (s: any) => {
    const url = pick(s, 'masterUrl', 'master_url');
    if (typeof url !== 'string' || !url) return;
    streams.push({
      url: https(url),
      backups: ((pick(s, 'backupUrls', 'backup_urls') as string[] | undefined) ?? []).filter((b) => typeof b === 'string').map(https),
      size: Number(pick(s, 'size') ?? 0) || Infinity,
      audioBitrate: Number(pick(s, 'audioBitrate', 'audio_bitrate') ?? 0),
    });
  };
  for (const src of [pick(pick(video, 'media') ?? {}, 'stream'), v2?.stream]) {
    for (const list of Object.values<any>(src ?? {})) for (const s of Array.isArray(list) ? list : []) add(s);
    if (streams.length) break;
  }
  // Cùng một audio ở mọi chất lượng: file nhỏ nhất tải ít nhất.
  streams.sort((a, b) => a.size - b.size);

  const capa = pick(video, 'capa');
  const duration = Number(pick(capa ?? {}, 'duration') ?? pick(v2video, 'duration') ?? 0);
  const title = String(pick(note, 'title', 'displayTitle', 'display_title') ?? pick(note, 'desc') ?? '').trim();
  if (!streams.length && !subtitles.length) return null;
  const hv = opaque.hasHumanVoice;
  const hasVoice = hv === 'true' || hv === true ? true : hv === 'false' || hv === false ? false : null;
  return { noteId: id, title, duration, videoLanguage, hasVoice, subtitles, streams };
}

/** Chọn phụ đề: ưu tiên ngôn ngữ người dùng chỉ định, rồi bản gốc ('source'). */
export function pickXhsSubtitle(
  subs: XhsSubtitle[],
  sourcePref: string,
  same: (a: string, b: string) => boolean,
): XhsSubtitle | null {
  if (!subs.length) return null;
  if (sourcePref) {
    const hit = subs.find((s) => s.key === 'source' && same(s.language, sourcePref)) ?? subs.find((s) => same(s.language, sourcePref));
    if (hit) return hit;
  }
  return subs.find((s) => s.key === 'source') ?? subs[0]!;
}
