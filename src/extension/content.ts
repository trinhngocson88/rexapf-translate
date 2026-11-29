/**
 * Content script (ISOLATED world) trên youtube.com:
 *  - lấy phụ đề qua page-hook, gộp câu, dịch trước theo vị trí đang phát,
 *  - đọc thuyết minh đúng thời điểm (chrome.tts qua background),
 *  - giảm âm lượng tiếng gốc khi đang đọc, hiển thị phụ đề dịch.
 */
import { BRIDGE, type BridgeEnvelope, type CaptionTrackInfo, type HookRequest, type HookResponse, type PlayerInfo } from '../shared/bridge.ts';
import { findCueIndex, json3ToCues, json3ToCuesKeepLines, type Json3 } from '../shared/captions.ts';
import { getLanguage, sameLang } from '../shared/languages.ts';
import { planNext, updateCps } from '../shared/scheduler.ts';
import { cacheGet, cacheSet, getSettings } from '../shared/storage.ts';
import type { BgMessage, Cue, DubStatus, Settings, TranslateResult, TtsResult } from '../shared/types.ts';
import { Overlay } from './overlay.ts';

const BATCH = 24;
const LOOKAHEAD_S = 120;
const TICK_MS = 120;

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
  track: CaptionTrackInfo;
  cues: Cue[];
  translations: Map<number, string>;
  spoken: Set<number>;
  needsTranslate: boolean;
  sourceLang: string;
  cacheKey: string;
  translating: boolean;
  failures: number;
}

let settings: Settings;
let session: Session | null = null;
let sessionToken = 0;
let status: DubStatus = { state: 'idle', message: 'Đang chờ video', cues: 0, translated: 0, spoken: 0 };
let speaking: { index: number } | null = null;
let cpsEstimate = 14;
const overlay = new Overlay();

function setStatus(patch: Partial<DubStatus>) {
  status = { ...status, ...patch };
  if (session) {
    status.cues = session.cues.length;
    status.translated = session.translations.size;
    status.spoken = session.spoken.size;
  }
  overlay.setBadge(status.state, status.message);
}

function video(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video, video.html5-main-video');
}
function adShowing(): boolean {
  return !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting');
}
function currentVideoId(): string | null {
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
    speaking = null;
    void bg({ type: 'tts.stop' });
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
  if (asr.length && asr.every((t) => sameLang(t.languageCode, target)) && !manual.length) return 'same';
  const pref = settings.sourceLang !== 'auto' ? settings.sourceLang : asr[0]?.languageCode ?? '';
  const ordered = [
    ...manual.filter((t) => pref && sameLang(t.languageCode, pref)),
    ...manual.filter((t) => !sameLang(t.languageCode, target)),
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

// ---------- Khởi tạo phiên cho video ----------
async function startSession(videoId: string) {
  const token = ++sessionToken;
  stopSpeech();
  session = null;
  overlay.setText('');
  if (!settings.enabled) return setStatus({ state: 'disabled', message: 'Đã tắt', videoId });
  setStatus({ state: 'loading', message: 'Đang đọc phụ đề…', videoId, track: undefined, cues: 0, translated: 0, spoken: 0 });
  const info = await getPlayerInfo(videoId);
  if (token !== sessionToken) return;
  if (!info) return setStatus({ state: 'error', message: 'Không đọc được thông tin video' });
  const pick = pickTrack(info);
  if (pick === null) return setStatus({ state: 'nocaptions', message: 'Video không có phụ đề — chưa hỗ trợ (bản sau: nhận dạng giọng nói)' });
  if (pick === 'same') return setStatus({ state: 'same-lang', message: 'Video đã ở ngôn ngữ đích' });

  const r = await hook<Extract<HookResponse, { kind: 'captions' }>>(
    { kind: 'captions', videoId, baseUrl: pick.track.baseUrl, languageCode: pick.track.languageCode, tlang: pick.tlang },
    45000,
  ).catch((e) => ({ kind: 'captions', ok: false, error: String(e) }) as const);
  if (token !== sessionToken) return;
  if (!r.ok) return setStatus({ state: 'error', message: r.error });

  const json = r.json as Json3;
  const cues = pick.needsTranslate ? json3ToCues(json) : json3ToCuesKeepLines(json);
  if (!cues.length) return setStatus({ state: 'nocaptions', message: 'Phụ đề rỗng' });

  const cacheKey = `${videoId}:${pick.track.vssId || pick.track.languageCode}:${settings.targetLang}:${settings.llmModel}`;
  const translations = new Map<number, string>();
  if (!pick.needsTranslate) cues.forEach((c, i) => translations.set(i, c.text));
  else {
    const cached = await cacheGet(cacheKey);
    for (const [k, v] of Object.entries(cached)) translations.set(Number(k), v);
  }
  if (token !== sessionToken) return;

  session = {
    token,
    videoId,
    title: info.title,
    track: pick.track,
    cues,
    translations,
    spoken: new Set(),
    needsTranslate: pick.needsTranslate,
    sourceLang: pick.track.languageCode,
    cacheKey,
    translating: false,
    failures: 0,
  };
  cpsEstimate = getLanguage(settings.targetLang).cps;
  const v = video();
  markSkippedBefore(v?.currentTime ?? 0);
  setStatus({
    state: 'ready',
    message: pick.needsTranslate ? 'Đang thuyết minh' : pick.tlang ? 'Thuyết minh (YouTube dịch)' : 'Thuyết minh (phụ đề gốc)',
    track: { lang: pick.track.languageCode, kind: pick.track.kind || 'manual', name: pick.track.name },
  });
  void pumpTranslations();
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

// ---------- Vòng lặp phát ----------
async function speakCue(index: number, rate: number) {
  const s = session!;
  const text = s.translations.get(index) ?? '';
  s.spoken.add(index);
  speaking = { index };
  duck.apply(true);
  if (settings.showSubtitles) overlay.setText(text);
  const lang = getLanguage(settings.targetLang).tts;
  const res = await bg<TtsResult>({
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
  if (res.ok) cpsEstimate = updateCps(cpsEstimate, text, rate, res.ms);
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
  if (speaking) return;
  if (s.needsTranslate && !s.translating) void pumpTranslations();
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
  bindVideo();
  overlay.mount();
  const id = currentVideoId();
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
    prev.mode !== settings.mode ||
    prev.llmModel !== settings.llmModel;
  if (restart) {
    lastVideoId = null;
    checkNavigation();
  } else if (duck.active) {
    const v = video();
    if (v) duck.set(v, duck.userVolume * settings.duckVolume);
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
