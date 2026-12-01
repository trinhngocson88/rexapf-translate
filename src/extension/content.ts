/**
 * Content script (ISOLATED world) trên youtube.com, x.com và xiaohongshu.com / rednote.com:
 *  - lấy phụ đề qua page-hook, gộp câu, dịch trước theo vị trí đang phát,
 *  - đọc thuyết minh đúng thời điểm (chrome.tts qua background),
 *  - giảm âm lượng tiếng gốc khi đang đọc, hiển thị phụ đề dịch.
 */
import { BRIDGE, type BridgeEnvelope, type CaptionTrackInfo, type HookRequest, type HookResponse, type PlayerInfo } from '../shared/bridge.ts';
import { findCueIndex, json3ToCues, json3ToCuesKeepLines, mergeChunks, type Json3 } from '../shared/captions.ts';
import { parseMaster, parseMediaPlaylist, parseSrt, parseVtt, xMediaId } from '../shared/hls.ts';
import { isXhsHost, pickXhsSubtitle, xhsNoteIdFromPath, type XhsNote } from '../shared/xhs.ts';
import { getLanguage, sameLang } from '../shared/languages.ts';
import { planNext, updateCps } from '../shared/scheduler.ts';
import { Mp4AudioSource } from '../shared/mp4-fetch.ts';
import { DashAudioSource } from '../shared/dash.ts';
import { douyinIdFromUrl, isDouyinHost, type DouyinAweme } from '../shared/douyin.ts';
import { cacheGet, cacheSet, getSettings, sttCacheGet, sttCacheSet } from '../shared/storage.ts';
import {
  bytesToBase64,
  dominantLanguage,
  encodeWav16k,
  planSttBatch,
  STT_FIRST_SECONDS,
  STT_LANGUAGES,
  STT_SAMPLE_RATE,
  STT_TARGET_SECONDS,
  sttCutPoint,
  sttLanguageHint,
  sttToChunks,
  type HlsSegment,
  type SttResult,
} from '../shared/stt.ts';
import { resolveRexVoice, rexVoiceName } from '../shared/rexapf.ts';
import type { AiTtsProvider, BgMessage, Cue, DubStatus, Settings, SynthResult, TranslateResult, TtsResult } from '../shared/types.ts';
import { Overlay } from './overlay.ts';

const BATCH = 24;
const LOOKAHEAD_S = 120;
const TICK_MS = 120;
/** Giọng AI: tạo audio trước bao nhiêu giây (đủ bù độ trễ mạng, không tạo thừa nếu người xem bỏ ngang). */
const AUDIO_LOOKAHEAD_S = 35;
const AUDIO_CONCURRENCY = 3;

// ---------- Bridge tới page-hook ----------
let bridgeSeq = 0;
const pending = new Map<number, (p: HookResponse) => void>();
window.addEventListener('message', (ev) => {
  if (ev.source !== window) return;
  const m = ev.data as BridgeEnvelope;
  if (!m || m.channel !== BRIDGE || m.dir !== 'toContent') return;
  pending.get(m.id)?.(m.payload as HookResponse);
  pending.delete(m.id);
});
function hook<T extends HookResponse>(payload: HookRequest, timeout = 15000): Promise<T> {
  const id = ++bridgeSeq;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      pending.delete(id);
      reject(new Error('page-hook timeout'));
    }, timeout);
    pending.set(id, (p) => {
      clearTimeout(t);
      resolve(p as T);
    });
    const env: BridgeEnvelope = { channel: BRIDGE, dir: 'toHook', id, payload };
    window.postMessage(env, '*');
  });
}

function bg<T>(msg: BgMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

// ---------- Trạng thái phiên ----------
interface Session {
  token: number;
  videoId: string;
  title: string;
  cues: Cue[];
  translations: Map<number, string>;
  spoken: Set<number>;
  needsTranslate: boolean;
  sourceLang: string;
  cacheKey: string;
  translating: boolean;
  failures: number;
  /** Audio giọng AI đã tạo sẵn: index → {url, duration}. */
  audio: Map<number, { url: string; duration: number }>;
  audioPending: Set<number>;
  audioFails: Map<number, number>;
}

let settings: Settings;
let session: Session | null = null;
let sessionToken = 0;
let status: DubStatus = { state: 'idle', message: 'Đang chờ video', cues: 0, translated: 0, spoken: 0 };
let speaking: { index: number; kind: 'chrome' | 'ai' } | null = null;
/** Lỗi giọng AI không tự khỏi (key sai, hết token…) → tạm dùng giọng Chrome tới khi đổi cài đặt. */
let aiDown: string | null = null;
let aiPauseUntil = 0;
const aiProvider = (): AiTtsProvider | null => (settings.ttsProvider === 'chrome' ? null : settings.ttsProvider);
const useAi = () => !!aiProvider() && !aiDown;
function voiceLabel(): string {
  const p = aiProvider();
  if (!p) return 'Giọng Chrome';
  if (aiDown) return 'Giọng Chrome (dự phòng)';
  return p === 'rexapf' ? `RexAPF · ${rexVoiceName(resolveRexVoice(settings.rexapfVoice, settings.targetLang))}` : `VieNeu · ${settings.vieneuVoice}`;
}
let cpsEstimate = 14;
const overlay = new Overlay();

function setStatus(patch: Partial<DubStatus>) {
  status = { ...status, ...patch };
  if (session) {
    status.cues = session.cues.length;
    status.translated = session.translations.size;
    status.spoken = session.spoken.size;
    status.audioReady = session.audio.size;
  }
  status.voice = voiceLabel();
  overlay.setBadge(status.state, status.message);
}

const SITE: 'youtube' | 'x' | 'xhs' | 'douyin' = /(^|\.)(x|twitter)\.com$/.test(location.hostname)
  ? 'x'
  : isXhsHost(location.hostname)
    ? 'xhs'
    : isDouyinHost(location.hostname)
      ? 'douyin'
      : 'youtube';

/** Xiaohongshu: video của ghi chú đang mở (trang chi tiết hoặc popup từ feed). */
function xhsVideo(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>('#noteContainer video, .note-detail-mask video, .note-container video, .player-container video');
}

/**
 * Douyin: video đang xem — trang /video/<id> (video-detail) hoặc video đang phát của feed / popup
 * (`feed-active-video`, mã ở `data-e2e-vid`). Nhiều lớp (popup trên feed) → lấy cái đang hiện, đang phát.
 */
function douyinPick(): { v: HTMLVideoElement; id: string } | null {
  const out: Array<{ v: HTMLVideoElement; id: string }> = [];
  for (const v of document.querySelectorAll<HTMLVideoElement>('[data-e2e="feed-active-video"] video')) {
    const id = v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid');
    if (id && /^\d{8,}$/.test(id)) out.push({ v, id });
  }
  const detail = document.querySelector<HTMLVideoElement>('[data-e2e="video-detail"] [data-e2e="player-container"] video, [data-e2e="video-detail"] video');
  const urlId = douyinIdFromUrl(location.href);
  if (detail && urlId) out.push({ v: detail, id: urlId });
  const shown = out.filter((c) => visibleArea(c.v) > 0);
  shown.sort((a, b) => Number(a.v.paused) - Number(b.v.paused) || visibleArea(b.v) - visibleArea(a.v));
  return shown[0] ?? null;
}

// ---------- X: chọn video đang xem (timeline có nhiều video, tự phát khi tắt tiếng) ----------
let xVideo: HTMLVideoElement | null = null;
function xIdOf(v: HTMLVideoElement): string | null {
  return xMediaId(v.poster) ?? xMediaId(v.currentSrc);
}
function visibleArea(v: HTMLVideoElement): number {
  const r = v.getBoundingClientRect();
  const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
  return w > 0 && h > 0 ? w * h : 0;
}
function xPickVideo(): HTMLVideoElement | null {
  // Giữ video đang thuyết minh nếu vẫn còn trên trang, còn bật tiếng và chưa có video khác được bật tiếng phát.
  const all = [...document.querySelectorAll<HTMLVideoElement>('video')].filter((v) => xIdOf(v));
  const playing = all.filter((v) => !v.paused && !v.muted && v.volume > 0 && visibleArea(v) > 0);
  if (xVideo?.isConnected && !xVideo.muted && (!xVideo.paused || !playing.length) && xIdOf(xVideo)) return xVideo;
  playing.sort((a, b) => visibleArea(b) - visibleArea(a));
  xVideo = playing[0] ?? null;
  return xVideo;
}

function video(): HTMLVideoElement | null {
  if (SITE === 'x') return xVideo?.isConnected ? xVideo : null;
  if (SITE === 'xhs') return xhsVideo();
  if (SITE === 'douyin') return douyinPick()?.v ?? null;
  return document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video, video.html5-main-video');
}
function adShowing(): boolean {
  if (SITE !== 'youtube') return false;
  return !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting');
}
function currentVideoId(): string | null {
  if (SITE === 'x') {
    const v = xPickVideo();
    return v ? xIdOf(v) : null;
  }
  if (SITE === 'xhs') return xhsVideo() ? xhsNoteIdFromPath(location.pathname) : null;
  if (SITE === 'douyin') return douyinPick()?.id ?? null;
  const u = new URL(location.href);
  if (u.pathname === '/watch') return u.searchParams.get('v');
  const m = u.pathname.match(/^\/(shorts|live)\/([\w-]{6,})/);
  return m ? m[2]! : null;
}

// ---------- Ducking âm lượng gốc ----------
const duck = {
  active: false,
  userVolume: 1,
  ours: false,
  apply(on: boolean) {
    const v = video();
    if (!v) return;
    if (on && !this.active) {
      this.userVolume = v.volume;
      this.active = true;
      this.set(v, this.userVolume * settings.duckVolume);
    } else if (!on && this.active) {
      this.active = false;
      this.set(v, this.userVolume);
    }
  },
  set(v: HTMLVideoElement, vol: number) {
    this.ours = true;
    v.volume = Math.max(0, Math.min(1, vol));
    queueMicrotask(() => (this.ours = false));
  },
  onVolumeChange(v: HTMLVideoElement) {
    // Người dùng tự chỉnh âm lượng khi đang duck → coi đó là âm lượng gốc mới.
    if (this.ours || !this.active) return;
    this.userVolume = Math.min(1, v.volume / Math.max(0.01, settings.duckVolume));
  },
};

function stopSpeech() {
  if (speaking) {
    const kind = speaking.kind;
    speaking = null;
    void bg({ type: kind === 'ai' ? 'audio.stop' : 'tts.stop' });
  }
  duck.apply(false);
}

// ---------- Chọn track phụ đề ----------
function pickTrack(info: PlayerInfo): { track: CaptionTrackInfo; tlang?: string; needsTranslate: boolean } | 'same' | null {
  const target = settings.targetLang;
  const tracks = info.tracks.filter((t) => t.baseUrl);
  if (!tracks.length) return null;
  const manual = tracks.filter((t) => t.kind !== 'asr');
  const asr = tracks.filter((t) => t.kind === 'asr');
  // Có sẵn phụ đề thủ công đúng ngôn ngữ đích → đọc thẳng.
  const manualTarget = manual.find((t) => sameLang(t.languageCode, target));
  if (manualTarget) return { track: manualTarget, needsTranslate: false };
  // Video vốn nói ngôn ngữ đích → không cần thuyết minh.
  const defTrack = tracks.find((t) => t.isDefault);
  if (!manual.length && (defTrack ? defTrack.kind === 'asr' && sameLang(defTrack.languageCode, target) : asr.length && asr.every((t) => sameLang(t.languageCode, target))))
    return 'same';
  // Video lồng tiếng nhiều ngôn ngữ: chỉ ASR của audio đang phát là có nội dung → đặt lên đầu.
  const def = tracks.find((t) => t.isDefault);
  if (def) asr.sort((a, b) => Number(b === def) - Number(a === def));
  const pref = settings.sourceLang !== 'auto' ? settings.sourceLang : def?.languageCode ?? asr[0]?.languageCode ?? '';
  const ordered = [
    ...manual.filter((t) => pref && sameLang(t.languageCode, pref)),
    ...manual.filter((t) => !sameLang(t.languageCode, target)),
    ...asr.filter((t) => pref && sameLang(t.languageCode, pref)),
    ...asr.filter((t) => !sameLang(t.languageCode, target)),
  ];
  const src = ordered[0];
  if (!src) return 'same';
  if (settings.engine === 'youtube' && src.isTranslatable) {
    return { track: src, tlang: getLanguage(target).yt, needsTranslate: false };
  }
  return { track: src, needsTranslate: true };
}

async function getPlayerInfo(videoId: string): Promise<PlayerInfo | null> {
  for (let i = 0; i < 20; i++) {
    const r = await hook<Extract<HookResponse, { kind: 'player' }>>({ kind: 'player' }).catch(() => null);
    if (r?.info && r.info.videoId === videoId) return r.info;
    await new Promise((res) => setTimeout(res, 500));
  }
  return null;
}

// ---------- Nguồn phụ đề theo trang ----------
interface Loaded {
  title: string;
  cues: Cue[];
  needsTranslate: boolean;
  sourceLang: string;
  cacheKey: string;
  track: { lang: string; kind: string; name: string };
  readyMessage: string;
  /** Video không phụ đề: phần nhận dạng giọng nói còn lại chạy tiếp sau khi bắt đầu thuyết minh. */
  stt?: SttJob;
}
type LoadResult = Loaded | { state: DubStatus['state']; message: string };

async function loadYouTube(videoId: string): Promise<LoadResult | null> {
  const token = sessionToken;
  const info = await getPlayerInfo(videoId);
  if (token !== sessionToken) return null;
  if (!info) return { state: 'error', message: 'Không đọc được thông tin video' };
  const pick = pickTrack(info);
  if (pick === null) return { state: 'nocaptions', message: 'Video không có phụ đề — chưa hỗ trợ (bản sau: nhận dạng giọng nói)' };
  if (pick === 'same') return { state: 'same-lang', message: 'Video đã ở ngôn ngữ đích' };

  const r = await hook<Extract<HookResponse, { kind: 'captions' }>>(
    { kind: 'captions', videoId, baseUrl: pick.track.baseUrl, languageCode: pick.track.languageCode, tlang: pick.tlang },
    45000,
  ).catch((e) => ({ kind: 'captions', ok: false, error: String(e) }) as const);
  if (token !== sessionToken) return null;
  if (!r.ok) return { state: 'error', message: r.error };

  const json = r.json as Json3;
  return {
    title: info.title,
    cues: pick.needsTranslate ? json3ToCues(json) : json3ToCuesKeepLines(json),
    needsTranslate: pick.needsTranslate,
    sourceLang: pick.track.languageCode,
    cacheKey: `${videoId}:${pick.track.vssId || pick.track.languageCode}:${settings.targetLang}:${settings.llmModel}`,
    track: { lang: pick.track.languageCode, kind: pick.track.kind || 'manual', name: pick.track.name },
    readyMessage: pick.needsTranslate ? 'Đang thuyết minh' : pick.tlang ? 'Thuyết minh (YouTube dịch)' : 'Thuyết minh (phụ đề gốc)',
  };
}

async function hookText(url: string): Promise<string> {
  const r = await hook<Extract<HookResponse, { kind: 'fetchText' }>>({ kind: 'fetchText', url }, 20000);
  if (!r.ok) throw new Error(r.error);
  return r.text;
}

/** X: phụ đề tự động (WebVTT) khai báo trong master playlist HLS của video. */
async function loadX(mediaId: string): Promise<LoadResult | null> {
  const token = sessionToken;
  let master: { url: string; text: string } | null = null;
  for (let i = 0; i < 16 && !master; i++) {
    const r = await hook<Extract<HookResponse, { kind: 'hls' }>>({ kind: 'hls', mediaId }).catch(() => null);
    if (token !== sessionToken) return null;
    master = r?.master ?? null;
    if (!master) await new Promise((res) => setTimeout(res, 500));
  }
  if (!master) return { state: 'error', message: 'Không đọc được luồng video X (tải lại trang)' };
  const subs = parseMaster(master.text, master.url).filter((r) => r.type === 'SUBTITLES');
  if (!subs.length) return loadXSpeech(mediaId, master);
  const pref = settings.sourceLang !== 'auto' ? settings.sourceLang : '';
  const sub = subs.find((r) => pref && r.language && sameLang(r.language, pref)) ?? subs.find((r) => !r.language || !sameLang(r.language, settings.targetLang));
  if (!sub) return { state: 'same-lang', message: 'Video đã ở ngôn ngữ đích' };
  try {
    const pl = parseMediaPlaylist(await hookText(sub.uri), sub.uri);
    const vtts = await Promise.all(pl.segments.slice(0, 60).map((u) => hookText(u)));
    if (token !== sessionToken) return null;
    const lang = sub.language ?? 'auto';
    const article = video()?.closest('article');
    const title = (article?.querySelector('[data-testid="tweetText"]')?.textContent ?? document.title).trim().slice(0, 200);
    return {
      title,
      cues: mergeChunks(parseVtt(...vtts)),
      needsTranslate: true,
      sourceLang: lang,
      cacheKey: `x:${mediaId}:${lang}:${settings.targetLang}:${settings.llmModel}`,
      track: { lang, kind: sub.autoGenerated ? 'asr' : 'manual', name: sub.name ?? lang },
      readyMessage: 'Đang thuyết minh',
    };
  } catch (e) {
    return { state: 'error', message: `Lỗi tải phụ đề X: ${(e as Error).message}` };
  }
}

// ---------- X không có phụ đề: nhận dạng giọng nói (RexAPF STT) ----------
/** Chỉ nhận dạng trước vị trí đang xem ngần này giây (không tốn phút miễn phí nếu người xem bỏ ngang). */
const STT_LOOKAHEAD_S = 150;
const FETCH_CONCURRENCY = 4;

/**
 * Nguồn audio cho nhận dạng: chia theo "phần" có thời lượng biết trước
 * (X: segment HLS 3 s; Xiaohongshu: khung 3 s của file MP4).
 */
interface AudioFeed {
  parts: HlsSegment[];
  /** Tải + giải mã các phần liền nhau → PCM 16 kHz mono, và thời điểm bắt đầu thật. */
  load(idx: number[]): Promise<{ pcm: Float32Array; start: number }>;
}

interface SttJob {
  /** Khóa lưu bản nhận dạng (vd `x:<mediaId>`, `xhs:<noteId>`). */
  key: string;
  feed: AudioFeed;
  next: number;
  /** PCM 16 kHz chưa gửi (phần sau điểm cắt của lần trước). */
  carry: Float32Array;
  carryStart: number;
  /** Gợi ý ngôn ngữ gửi máy chủ; khóa theo ngôn ngữ nhận được ở đoạn đầu khi để "tự nhận". */
  hint: string;
  lang: string | null;
  cues: Cue[];
  done: boolean;
  remaining?: number;
}

const fmtTime = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function hookBytes(url: string): Promise<ArrayBuffer> {
  const r = await hook<Extract<HookResponse, { kind: 'fetchBytes' }>>({ kind: 'fetchBytes', url }, 30000);
  if (!r.ok) throw new Error(r.error);
  return r.bytes;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (k < items.length) {
        const i = k++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/** Audio nén (fMP4/AAC, ADTS…) → PCM mono 16 kHz. */
async function decodeAudio16k(parts: Array<ArrayBuffer | Uint8Array>): Promise<Float32Array> {
  const total = parts.reduce((a, b) => a + b.byteLength, 0);
  const buf = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    buf.set(p instanceof Uint8Array ? p : new Uint8Array(p), o);
    o += p.byteLength;
  }
  if (!total) return new Float32Array(0);
  const ctx = new OfflineAudioContext(1, 1, STT_SAMPLE_RATE);
  const ab = await ctx.decodeAudioData(buf.buffer);
  const ch0 = ab.getChannelData(0);
  if (ab.numberOfChannels === 1) return ch0.slice();
  const out = new Float32Array(ab.length);
  for (let c = 0; c < ab.numberOfChannels; c++) {
    const d = ab.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += d[i]! / ab.numberOfChannels;
  }
  return out;
}

class AudioLoadError extends Error {
  fatal: boolean;
  constructor(message: string, fatal: boolean) {
    super(message);
    this.fatal = fatal;
  }
}

/** X: segment audio fMP4 của HLS (tải qua x-hook vì CDN chỉ cho origin x.com). */
function xAudioFeed(init: string | undefined, parts: HlsSegment[]): AudioFeed {
  return {
    parts,
    async load(idx) {
      const urls = [...(init ? [init] : []), ...idx.map((i) => parts[i]!.url)];
      let bytes: ArrayBuffer[];
      try {
        bytes = await mapLimit(urls, FETCH_CONCURRENCY, hookBytes);
      } catch (e) {
        throw new AudioLoadError(`Lỗi tải audio X: ${(e as Error).message}`, false);
      }
      try {
        return { pcm: await decodeAudio16k(bytes), start: parts[idx[0]!]!.start };
      } catch {
        throw new AudioLoadError('Không giải mã được audio video X', true);
      }
    },
  };
}

/** Xiaohongshu: chỉ tải byte audio AAC của file MP4 (HTTP Range), đóng khung ADTS rồi giải mã. */
async function mp4AudioFeed(urls: string[]): Promise<AudioFeed> {
  const src = new Mp4AudioSource(urls);
  try {
    await src.open();
  } catch (e) {
    throw new AudioLoadError(`Lỗi đọc video: ${(e as Error).message}`, true);
  }
  const STEP = 3;
  const parts: HlsSegment[] = [];
  for (let t = 0; t < src.duration; t += STEP) parts.push({ url: '', start: t, duration: Math.min(STEP, src.duration - t) });
  return {
    parts,
    async load(idx) {
      const a = parts[idx[0]!]!;
      const b = parts[idx[idx.length - 1]!]!;
      let r: { adts: Uint8Array<ArrayBuffer>; start: number };
      try {
        r = await src.load(a.start, b.start + b.duration);
      } catch (e) {
        throw new AudioLoadError(`Lỗi tải audio: ${(e as Error).message}`, false);
      }
      try {
        return { pcm: await decodeAudio16k([r.adts]), start: r.start };
      } catch {
        throw new AudioLoadError('Không giải mã được audio video', true);
      }
    },
  };
}

/** Douyin: luồng audio DASH riêng (fMP4 + sidx) — chỉ tải các fragment cần, không tải video. */
async function dashAudioFeed(urls: string[], indexEnd: number): Promise<AudioFeed> {
  const src = new DashAudioSource(urls);
  try {
    await src.open(indexEnd);
  } catch (e) {
    throw new AudioLoadError(`Lỗi đọc audio: ${(e as Error).message}`, true);
  }
  const parts: HlsSegment[] = src.fragments.map((f) => ({ url: '', start: f.start, duration: f.duration }));
  return {
    parts,
    async load(idx) {
      let r: { bytes: Uint8Array<ArrayBuffer>; start: number };
      try {
        r = await src.load(idx[0]!, idx[idx.length - 1]!);
      } catch (e) {
        throw new AudioLoadError(`Lỗi tải audio: ${(e as Error).message}`, false);
      }
      try {
        return { pcm: await decodeAudio16k([r.bytes]), start: r.start };
      } catch {
        throw new AudioLoadError('Không giải mã được audio video', true);
      }
    },
  };
}

/** Một bước: tải ~90 s audio kế tiếp, cắt ở chỗ lặng, gửi nhận dạng, nối câu mới vào job.cues. */
async function sttStep(job: SttJob, isCurrent: () => boolean): Promise<Extract<SttResult, { ok: false }> | null> {
  const parts = job.feed.parts;
  const idx = planSttBatch(parts, job.next, job.carry.length / STT_SAMPLE_RATE, job.next ? STT_TARGET_SECONDS : STT_FIRST_SECONDS);
  const last = job.next + idx.length >= parts.length;
  let pcm = job.carry;
  let start = job.carryStart;
  if (idx.length) {
    let fresh: { pcm: Float32Array; start: number };
    try {
      fresh = await job.feed.load(idx);
    } catch (e) {
      const err = e as AudioLoadError;
      return { ok: false, fatal: !!err.fatal, error: err.message };
    }
    if (!isCurrent()) return null;
    if (!pcm.length) start = fresh.start;
    const merged = new Float32Array(pcm.length + fresh.pcm.length);
    merged.set(pcm);
    merged.set(fresh.pcm, pcm.length);
    pcm = merged;
  }
  const cut = sttCutPoint(pcm, last);
  const send = pcm.subarray(0, cut);
  const from = start;
  if (send.length >= STT_SAMPLE_RATE * 0.3) {
    setStatus({ message: `Đang nhận dạng giọng nói… ${fmtTime(from)}–${fmtTime(from + send.length / STT_SAMPLE_RATE)}` });
    let res: SttResult | null = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      res = await bg<SttResult>({ type: 'stt.transcribe', wav: bytesToBase64(encodeWav16k(send)), language: job.hint }).catch(
        (e) => ({ ok: false, fatal: false, error: String(e) }) as SttResult,
      );
      if (!isCurrent()) return null;
      if (res.ok || res.fatal) break;
      setStatus({ message: res.error });
      await sleep(Math.min(30, res.retryAfter ?? 2 * (attempt + 1)) * 1000);
      if (!isCurrent()) return null;
    }
    if (!res || !res.ok) return res ?? { ok: false, fatal: false, error: 'STT lỗi' };
    if (res.remainingSeconds !== undefined) job.remaining = res.remainingSeconds;
    const lang = dominantLanguage(res.segments) ?? res.language;
    if (!job.lang && lang) {
      job.lang = lang;
      if (job.hint === 'auto' && (STT_LANGUAGES as readonly string[]).includes(lang)) job.hint = lang;
    }
    // Mỗi đoạn gộp câu riêng (điểm cắt nằm ở chỗ lặng) → chỉ nối thêm, chỉ số câu cũ không đổi.
    const fresh = mergeChunks(sttToChunks(res.segments, from)).filter((c) => !job.cues.length || c.start >= job.cues.at(-1)!.start);
    job.cues.push(...fresh);
  }
  job.carry = pcm.slice(cut);
  job.carryStart = from + cut / STT_SAMPLE_RATE;
  job.next += idx.length;
  if (last) job.carry = new Float32Array(0);
  job.done = last;
  return null;
}

function xTitle(): string {
  const article = video()?.closest('article');
  return (article?.querySelector('[data-testid="tweetText"]')?.textContent ?? document.title).trim().slice(0, 200);
}

async function loadXSpeech(mediaId: string, master: { url: string; text: string }): Promise<LoadResult | null> {
  if (!settings.sttEnabled)
    return { state: 'nocaptions', message: 'Video X này không có phụ đề (bật “Nhận dạng giọng nói” trong Cài đặt để thuyết minh)' };
  const token = sessionToken;
  const base = (lang: string, cues: Cue[], stt?: SttJob): Loaded => ({
    title: xTitle(),
    cues,
    needsTranslate: true,
    sourceLang: lang,
    cacheKey: `x:${mediaId}:stt:${settings.targetLang}:${settings.llmModel}`,
    track: { lang, kind: 'asr', name: 'Nhận dạng giọng nói' },
    readyMessage: 'Đang thuyết minh',
    stt,
  });
  const cached = await sttCacheGet(`x:${mediaId}`);
  if (token !== sessionToken) return null;
  if (cached?.cues.length) return base(cached.lang, cached.cues);

  const audio = parseMaster(master.text, master.url).filter((r) => r.type === 'AUDIO');
  // Bitrate thấp nhất là đủ cho nhận dạng (16 kHz) và tải nhanh nhất.
  const rate = (r: (typeof audio)[number]) => Number(r.groupId?.match(/(\d+)/)?.[1] ?? Infinity);
  const pick = audio.sort((a, b) => rate(a) - rate(b))[0];
  if (!pick) return { state: 'nocaptions', message: 'Video X này không có phụ đề và không có luồng audio riêng' };
  let feed: AudioFeed;
  try {
    const pl = parseMediaPlaylist(await hookText(pick.uri), pick.uri);
    if (token !== sessionToken) return null;
    let t = 0;
    const segs = pl.segments.map((url, i) => {
      const d = pl.durations[i] || 3;
      const seg = { url, start: t, duration: d };
      t += d;
      return seg;
    });
    if (!segs.length) return { state: 'nocaptions', message: 'Luồng audio rỗng' };
    feed = xAudioFeed(pl.init, segs);
  } catch (e) {
    return { state: 'error', message: `Lỗi tải audio X: ${(e as Error).message}` };
  }
  return runFirstStt(`x:${mediaId}`, feed, '', base);
}

/** Tạo job nhận dạng, chạy tới câu đầu tiên rồi trả phiên (phần còn lại chạy tiếp trong runStt). */
async function runFirstStt(key: string, feed: AudioFeed, detectedLang: string, base: (lang: string, cues: Cue[], stt?: SttJob) => Loaded): Promise<LoadResult | null> {
  const token = sessionToken;
  const pref = settings.sourceLang !== 'auto' ? settings.sourceLang : detectedLang;
  const job: SttJob = { key, feed, next: 0, carry: new Float32Array(0), carryStart: 0, hint: sttLanguageHint(pref), lang: null, cues: [], done: false };
  setStatus({ message: 'Video không có phụ đề — đang nhận dạng giọng nói…', track: { lang: '', kind: 'asr', name: 'Nhận dạng giọng nói' } });
  // Chạy tới khi có câu đầu tiên (đoạn đầu có thể chỉ là nhạc).
  while (!job.cues.length && !job.done) {
    const err = await sttStep(job, () => token === sessionToken);
    if (token !== sessionToken) return null;
    if (err) return { state: 'error', message: err.error };
  }
  if (!job.cues.length) return { state: 'nocaptions', message: 'Không nhận ra lời nói trong video' };
  const lang = job.lang ?? (job.hint !== 'auto' ? job.hint : 'auto');
  if (sameLang(lang, settings.targetLang)) return { state: 'same-lang', message: 'Video đã ở ngôn ngữ đích' };
  if (job.done) void sttCacheSet(key, { lang, cues: job.cues });
  return base(lang, job.cues, job.done ? undefined : job);
}

// ---------- Xiaohongshu / rednote ----------
async function loadXhs(noteId: string): Promise<LoadResult | null> {
  const token = sessionToken;
  let note: XhsNote | null = null;
  for (let i = 0; i < 16 && !note; i++) {
    const r = await hook<Extract<HookResponse, { kind: 'xhsNote' }>>({ kind: 'xhsNote', noteId }).catch(() => null);
    if (token !== sessionToken) return null;
    note = r?.note ?? null;
    if (!note) await sleep(500);
  }
  if (!note) return { state: 'error', message: 'Không đọc được thông tin video Xiaohongshu (tải lại trang)' };
  const title = (note.title || document.title).slice(0, 200);
  const pref = settings.sourceLang !== 'auto' ? settings.sourceLang : '';

  // 1) Phụ đề sẵn có của XHS (SRT: bản gốc + bản dịch zh/en).
  const sub = pickXhsSubtitle(note.subtitles, pref, sameLang);
  if (sub) {
    if (sameLang(sub.language, settings.targetLang)) return { state: 'same-lang', message: 'Video đã ở ngôn ngữ đích' };
    try {
      const r = await fetch(sub.url, { credentials: 'omit' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const cues = mergeChunks(parseSrt(await r.text()));
      if (token !== sessionToken) return null;
      if (cues.length)
        return {
          title,
          cues,
          needsTranslate: true,
          sourceLang: sub.language,
          cacheKey: `xhs:${noteId}:${sub.language}:${settings.targetLang}:${settings.llmModel}`,
          track: { lang: sub.language, kind: 'asr', name: sub.key === 'source' ? 'Phụ đề Xiaohongshu' : `Phụ đề Xiaohongshu (${sub.language})` },
          readyMessage: 'Đang thuyết minh',
        };
    } catch {
      /* phụ đề hết hạn/lỗi → nhận dạng giọng nói */
    }
  }

  // 2) Không có phụ đề: nhận dạng giọng nói.
  // note.hasVoice (XHS tự phân tích) hay sai với tiếng nước ngoài → không dùng để bỏ qua.
  if (note.videoLanguage && sameLang(note.videoLanguage, settings.targetLang)) return { state: 'same-lang', message: 'Video đã ở ngôn ngữ đích' };
  if (!settings.sttEnabled)
    return { state: 'nocaptions', message: 'Video không có phụ đề (bật “Nhận dạng giọng nói” trong Cài đặt để thuyết minh)' };
  const base = (lang: string, cues: Cue[], stt?: SttJob): Loaded => ({
    title,
    cues,
    needsTranslate: true,
    sourceLang: lang,
    cacheKey: `xhs:${noteId}:stt:${settings.targetLang}:${settings.llmModel}`,
    track: { lang, kind: 'asr', name: 'Nhận dạng giọng nói' },
    readyMessage: 'Đang thuyết minh',
    stt,
  });
  const cached = await sttCacheGet(`xhs:${noteId}`);
  if (token !== sessionToken) return null;
  if (cached?.cues.length) return base(cached.lang, cached.cues);
  const s0 = note.streams[0];
  if (!s0) return { state: 'error', message: 'Không tìm thấy luồng video' };
  setStatus({ message: 'Video không có phụ đề — đang tải audio…', track: { lang: '', kind: 'asr', name: 'Nhận dạng giọng nói' } });
  let feed: AudioFeed;
  try {
    feed = await mp4AudioFeed([s0.url, ...s0.backups]);
  } catch (e) {
    return { state: 'error', message: (e as Error).message };
  }
  if (token !== sessionToken) return null;
  return runFirstStt(`xhs:${noteId}`, feed, note.videoLanguage ?? '', base);
}

// ---------- Douyin ----------
async function loadDouyin(awemeId: string): Promise<LoadResult | null> {
  const token = sessionToken;
  let aw: DouyinAweme | null = null;
  for (let i = 0; i < 8 && !aw; i++) {
    const r = await hook<Extract<HookResponse, { kind: 'douyinAweme' }>>({ kind: 'douyinAweme', awemeId }).catch(() => null);
    if (token !== sessionToken) return null;
    aw = r?.aweme ?? null;
    if (!aw) await sleep(1000);
  }
  if (!aw) return { state: 'error', message: 'Không đọc được thông tin video Douyin (tải lại trang)' };
  // Douyin không có phụ đề cho khách → nhận dạng giọng nói.
  if (!settings.sttEnabled)
    return { state: 'nocaptions', message: 'Video Douyin không có phụ đề (bật “Nhận dạng giọng nói” trong Cài đặt để thuyết minh)' };
  const title = (aw.title || document.title).slice(0, 200);
  const base = (lang: string, cues: Cue[], stt?: SttJob): Loaded => ({
    title,
    cues,
    needsTranslate: true,
    sourceLang: lang,
    cacheKey: `dy:${awemeId}:stt:${settings.targetLang}:${settings.llmModel}`,
    track: { lang, kind: 'asr', name: 'Nhận dạng giọng nói' },
    readyMessage: 'Đang thuyết minh',
    stt,
  });
  const cached = await sttCacheGet(`dy:${awemeId}`);
  if (token !== sessionToken) return null;
  if (cached?.cues.length) return base(cached.lang, cached.cues);
  setStatus({ message: 'Video không có phụ đề — đang tải audio…', track: { lang: '', kind: 'asr', name: 'Nhận dạng giọng nói' } });
  let feed: AudioFeed | null = null;
  let err = 'Không tìm thấy luồng audio';
  // Ưu tiên luồng audio riêng (bitrate thấp nhất), rồi MP4 nhỏ nhất (chỉ tải byte audio).
  for (const a of aw.audio) {
    try {
      feed = await dashAudioFeed(a.urls, a.indexEnd);
      break;
    } catch (e) {
      err = (e as Error).message;
    }
    if (token !== sessionToken) return null;
  }
  for (const m of feed ? [] : aw.mp4.slice(0, 2)) {
    try {
      feed = await mp4AudioFeed(m.urls);
      break;
    } catch (e) {
      err = (e as Error).message;
    }
    if (token !== sessionToken) return null;
  }
  if (token !== sessionToken) return null;
  if (!feed) return { state: 'error', message: err };
  return runFirstStt(`dy:${awemeId}`, feed, '', base);
}

/** Nhận dạng tiếp phần còn lại trong khi đang thuyết minh, luôn đi trước vị trí xem ~150 s. */
async function runStt(job: SttJob, s: Session) {
  const alive = () => session === s;
  while (alive() && !job.done) {
    const t = video()?.currentTime ?? 0;
    const ahead = job.carryStart + job.carry.length / STT_SAMPLE_RATE;
    if (ahead > t + STT_LOOKAHEAD_S) {
      await sleep(1000);
      continue;
    }
    const before = job.cues.length;
    const err = await sttStep(job, alive);
    if (!alive()) return;
    if (err) {
      if (err.fatal) {
        setStatus({ state: 'ready', message: `Nhận dạng dừng ở ${fmtTime(ahead)}: ${err.error}` });
        return;
      }
      setStatus({ message: err.error });
      await sleep(3000);
      continue;
    }
    if (job.cues.length > before) {
      setStatus({ state: 'ready', message: s.translations.size < job.cues.length ? 'Đang thuyết minh' : status.message });
      void pumpTranslations();
    }
  }
  if (alive() && job.done) {
    void sttCacheSet(job.key, { lang: job.lang ?? s.sourceLang, cues: job.cues });
    setStatus({ message: 'Đang thuyết minh' });
  }
}

// ---------- Khởi tạo phiên cho video ----------
async function startSession(videoId: string) {
  const token = ++sessionToken;
  stopSpeech();
  session = null;
  overlay.setText('');
  if (!settings.enabled) return setStatus({ state: 'disabled', message: 'Đã tắt', videoId });
  setStatus({ state: 'loading', message: 'Đang đọc phụ đề…', videoId, track: undefined, cues: 0, translated: 0, spoken: 0 });
  const r =
    SITE === 'x'
      ? await loadX(videoId)
      : SITE === 'xhs'
        ? await loadXhs(videoId)
        : SITE === 'douyin'
          ? await loadDouyin(videoId)
          : await loadYouTube(videoId);
  if (!r || token !== sessionToken) return;
  if (!('cues' in r)) return setStatus({ state: r.state, message: r.message });
  const { cues, cacheKey } = r;
  if (!cues.length) return setStatus({ state: 'nocaptions', message: 'Phụ đề rỗng' });

  const translations = new Map<number, string>();
  if (!r.needsTranslate) cues.forEach((c, i) => translations.set(i, c.text));
  else {
    const cached = await cacheGet(cacheKey);
    for (const [k, v] of Object.entries(cached)) translations.set(Number(k), v);
  }
  if (token !== sessionToken) return;

  session = {
    token,
    videoId,
    title: r.title,
    cues,
    translations,
    spoken: new Set(),
    needsTranslate: r.needsTranslate,
    sourceLang: r.sourceLang,
    cacheKey,
    translating: false,
    failures: 0,
    audio: new Map(),
    audioPending: new Set(),
    audioFails: new Map(),
  };
  cpsEstimate = getLanguage(settings.targetLang).cps;
  const v = video();
  markSkippedBefore(v?.currentTime ?? 0);
  setStatus({ state: 'ready', message: r.readyMessage, track: r.track });
  void pumpTranslations();
  if (r.stt) void runStt(r.stt, session);
}

/** Khi bắt đầu/tua: các câu đã qua coi như đã đọc. */
function markSkippedBefore(t: number) {
  if (!session) return;
  session.spoken.clear();
  const i0 = findCueIndex(session.cues, t);
  for (let i = 0; i < i0; i++) session.spoken.add(i);
}

// ---------- Dịch trước theo lô ----------
async function pumpTranslations() {
  const s = session;
  if (!s || !s.needsTranslate || s.translating) return;
  s.translating = true;
  try {
    while (session === s) {
      const t = video()?.currentTime ?? 0;
      const i0 = findCueIndex(s.cues, t);
      // Tìm câu đầu tiên chưa dịch trong vùng nhìn trước.
      let start = -1;
      for (let i = i0; i < s.cues.length && s.cues[i]!.start < t + LOOKAHEAD_S; i++) {
        if (!s.translations.has(i)) {
          start = i;
          break;
        }
      }
      if (start < 0) break;
      const idx: number[] = [];
      for (let i = start; i < s.cues.length && idx.length < BATCH; i++) {
        if (s.translations.has(i)) break;
        idx.push(i);
      }
      setStatus({ message: `Đang dịch… (${s.translations.size}/${s.cues.length})` });
      const res = await bg<TranslateResult>({
        type: 'translate',
        req: {
          items: idx.map((i) => {
            const c = s.cues[i]!;
            const next = s.cues[i + 1];
            return { text: c.text, dur: (next ? Math.max(c.end, next.start) : c.end + 1) - c.start };
          }),
          sourceLang: s.sourceLang,
          targetLang: settings.targetLang,
          context: s.cues.slice(Math.max(0, start - 3), start).map((c) => c.text),
          videoId: s.videoId,
          title: s.title,
        },
      }).catch((e) => ({ ok: false, error: String(e) }) as TranslateResult);
      if (session !== s) return;
      if (!res.ok) {
        s.failures++;
        setStatus({ state: s.failures >= 3 ? 'error' : 'ready', message: `Lỗi dịch: ${res.error}` });
        if (s.failures >= 3 || /License|API|401|403|quota|hạn mức/i.test(res.error)) break;
        await new Promise((r) => setTimeout(r, 1500 * s.failures));
        continue;
      }
      s.failures = 0;
      idx.forEach((i, k) => s.translations.set(i, res.translations[k] ?? ''));
      const obj: Record<number, string> = {};
      s.translations.forEach((v, k) => (obj[k] = v));
      void cacheSet(s.cacheKey, obj);
      setStatus({ state: 'ready', message: 'Đang thuyết minh' });
    }
  } finally {
    s.translating = false;
  }
}

// ---------- Tạo trước audio giọng AI ----------
function pumpAudio() {
  const s = session;
  const v = video();
  const provider = aiProvider();
  if (!s || !v || !provider || !useAi() || v.paused || adShowing() || Date.now() < aiPauseUntil) return;
  if (s.audioPending.size >= AUDIO_CONCURRENCY) return;
  const t = v.currentTime;
  const horizon = t + AUDIO_LOOKAHEAD_S * Math.max(1, v.playbackRate);
  for (let i = Math.max(0, findCueIndex(s.cues, t) - 1); i < s.cues.length && s.cues[i]!.start < horizon; i++) {
    if (s.audioPending.size >= AUDIO_CONCURRENCY) break;
    if (s.spoken.has(i) || s.audio.has(i) || s.audioPending.has(i) || (s.audioFails.get(i) ?? 0) >= 2) continue;
    const text = s.translations.get(i);
    if (!text?.trim()) continue;
    s.audioPending.add(i);
    void bg<SynthResult>({ type: 'ai.synth', provider, text })
      .catch((e) => ({ ok: false, fatal: false, error: String(e) }) as SynthResult)
      .then((r) => {
        s.audioPending.delete(i);
        if (session !== s) return;
        if (r.ok) {
          s.audio.set(i, { url: r.url, duration: r.duration });
          if (status.state === 'ready' && /VieNeu|RexAPF/.test(status.message)) setStatus({ message: 'Đang thuyết minh' });
          else setStatus({});
          return;
        }
        s.audioFails.set(i, (s.audioFails.get(i) ?? 0) + 1);
        if (r.fatal) {
          aiDown = r.error;
          setStatus({ message: `${r.error} → tạm dùng giọng Chrome` });
        } else {
          if (r.retryAfter) aiPauseUntil = Date.now() + r.retryAfter * 1000;
          setStatus({ message: r.error });
        }
      });
  }
}

/** Câu i phải chờ audio giọng AI (chưa lỗi quá 2 lần). */
function needsAudio(i: number): boolean {
  return useAi() && !!session && (session.audioFails.get(i) ?? 0) < 2;
}

// ---------- Vòng lặp phát ----------
async function speakCue(index: number, rate: number) {
  const s = session!;
  const text = s.translations.get(index) ?? '';
  s.spoken.add(index);
  const clip = useAi() ? s.audio.get(index) : undefined;
  speaking = { index, kind: clip ? 'ai' : 'chrome' };
  duck.apply(true);
  if (settings.showSubtitles) overlay.setText(text);
  const lang = getLanguage(settings.targetLang).tts;
  const res = clip
    ? await bg<TtsResult>({ type: 'audio.play', url: clip.url, rate, volume: settings.ttsVolume }).catch(
        () => ({ ok: false, event: 'error', ms: 0 }) as TtsResult,
      )
    : await bg<TtsResult>({
        type: 'tts.speak',
        text,
        lang,
        voiceName: settings.voiceName,
        rate,
        pitch: settings.pitch,
        volume: settings.ttsVolume,
      }).catch(() => ({ ok: false, event: 'error', ms: 0 }) as TtsResult);
  if (speaking?.index !== index) return; // đã bị dừng/thay thế
  speaking = null;
  if (clip) s.audio.delete(index); // giải phóng; nếu tua lại sẽ lấy từ cache (không tốn token)
  if (res.ok && !clip) cpsEstimate = updateCps(cpsEstimate, text, rate, res.ms);
  setStatus({});
  // Giữ duck nếu câu kế tiếp sắp bắt đầu ngay để tránh âm lượng nhấp nháy.
  const v = video();
  const next = s.cues[index + 1];
  if (!v || !next || next.start - v.currentTime > 0.6) duck.apply(false);
  if (settings.showSubtitles) overlay.setText('', 400);
}

function tick() {
  const s = session;
  const v = video();
  if (!s || !v || !settings.enabled) return;
  if (v.paused || v.ended || adShowing()) {
    if (speaking) stopSpeech();
    return;
  }
  if (s.needsTranslate && !s.translating) void pumpTranslations();
  pumpAudio();
  if (speaking) return;
  const plan = planNext({
    cues: s.cues,
    translations: s.translations,
    spoken: s.spoken,
    time: v.currentTime,
    baseRate: settings.rate,
    maxRate: settings.maxRate,
    playbackRate: v.playbackRate || 1,
    cps: cpsEstimate,
    lateTolerance: 1.2,
    durations: useAi() ? new Map([...s.audio].map(([k, a]) => [k, a.duration])) : undefined,
    requireAudio: needsAudio,
  });
  if (plan) void speakCue(plan.index, plan.rate);
  else if (duck.active) {
    const i = findCueIndex(s.cues, v.currentTime);
    const c = s.cues[i];
    if (!c || c.start - v.currentTime > 0.6) duck.apply(false);
  }
}

// ---------- Theo dõi video / điều hướng SPA ----------
let boundVideo: HTMLVideoElement | null = null;
function bindVideo() {
  const v = video();
  if (!v || v === boundVideo) return;
  boundVideo = v;
  v.addEventListener('seeking', () => {
    stopSpeech();
    overlay.setText('');
    markSkippedBefore(v.currentTime);
    void pumpTranslations();
  });
  v.addEventListener('pause', () => stopSpeech());
  v.addEventListener('volumechange', () => duck.onVolumeChange(v));
}

let lastVideoId: string | null = null;
function checkNavigation() {
  const id = currentVideoId();
  bindVideo();
  if (SITE === 'x') {
    const v = video();
    if (v) overlay.mount(v.closest<HTMLElement>('[data-testid="videoComponent"], [data-testid="videoPlayer"]') ?? v.parentElement);
  } else if (SITE === 'xhs') {
    const v = video();
    if (v) overlay.mount(v.closest<HTMLElement>('.player-container, .media-container') ?? v.parentElement);
  } else if (SITE === 'douyin') {
    const v = video();
    if (v) overlay.mount(v.closest<HTMLElement>('.xgplayer, [data-e2e="player-container"], [data-e2e="feed-active-video"]') ?? v.parentElement);
  } else overlay.mount(document.getElementById('movie_player'));
  if (id && id !== lastVideoId) {
    lastVideoId = id;
    void startSession(id);
  } else if (!id && lastVideoId) {
    lastVideoId = null;
    sessionToken++;
    session = null;
    stopSpeech();
    setStatus({ state: 'idle', message: 'Đang chờ video' });
  }
}

chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type === 'getStatus') sendResponse(status);
  else if (msg?.type === 'reload') {
    lastVideoId = null;
    checkNavigation();
    sendResponse({ ok: true });
  }
  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !changes.settings) return;
  const prev = settings;
  settings = { ...settings, ...(changes.settings.newValue as Settings) };
  overlay.setVisible(settings.showSubtitles);
  const restart =
    prev.enabled !== settings.enabled ||
    prev.targetLang !== settings.targetLang ||
    prev.engine !== settings.engine ||
    prev.sourceLang !== settings.sourceLang ||
    prev.sttEnabled !== settings.sttEnabled ||
    prev.mode !== settings.mode ||
    prev.llmModel !== settings.llmModel;
  if (restart) {
    lastVideoId = null;
    checkNavigation();
  } else if (duck.active) {
    const v = video();
    if (v) duck.set(v, duck.userVolume * settings.duckVolume);
  }
  if (
    prev.ttsProvider !== settings.ttsProvider ||
    prev.vieneuVoice !== settings.vieneuVoice ||
    prev.rexapfVoice !== settings.rexapfVoice ||
    prev.rexapfBaseUrl !== settings.rexapfBaseUrl ||
    (settings.ttsProvider === 'rexapf' && prev.targetLang !== settings.targetLang)
  )
    resetAi();
});

function resetAi() {
  aiDown = null;
  aiPauseUntil = 0;
  stopSpeech();
  if (session) {
    session.audio.clear();
    session.audioFails.clear();
  }
  setStatus({ message: status.state === 'ready' ? 'Đang thuyết minh' : status.message });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.secrets) {
    const o = changes.secrets.oldValue as any;
    const n = changes.secrets.newValue as any;
    if (o?.vieneuApiKey !== n?.vieneuApiKey || o?.rexapfApiKey !== n?.rexapfApiKey) resetAi();
  }
});

async function init() {
  settings = await getSettings();
  overlay.setVisible(settings.showSubtitles);
  document.addEventListener('yt-navigate-finish', () => checkNavigation());
  setInterval(checkNavigation, 1000);
  setInterval(tick, TICK_MS);
  checkNavigation();
}

void init();
