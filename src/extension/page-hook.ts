/**
 * Chạy trong MAIN world của trang YouTube (document_start).
 * - Đọc player response (danh sách phụ đề) từ đối tượng player.
 * - Theo dõi các request /api/timedtext của chính player để lấy URL hợp lệ
 *   (có tham số pot/proof-of-origin mà YouTube bắt buộc với nhiều video).
 * - Tải phụ đề json3 theo yêu cầu của content script.
 */
import { parseTimedtext, transcriptToJson3 } from '../shared/captions.ts';
import { BRIDGE, type BridgeEnvelope, type CaptionTrackInfo, type HookRequest, type HookResponse, type PlayerInfo } from '../shared/bridge.ts';

type AnyPlayer = HTMLElement & Record<string, any>;

const seenTimedtext = new Map<string, string>(); // videoId -> url gần nhất player đã dùng
const waiters: Array<{ videoId: string; resolve: (u: string) => void }> = [];

function noteTimedtext(url: string) {
  try {
    const u = new URL(url, location.origin);
    if (!u.pathname.includes('/api/timedtext')) return;
    const v = u.searchParams.get('v');
    if (!v) return;
    seenTimedtext.set(v, u.toString());
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.videoId === v) {
        waiters[i]!.resolve(u.toString());
        waiters.splice(i, 1);
      }
    }
  } catch {
    /* bỏ qua */
  }
}

/**
 * Nội dung phụ đề mà chính player đã tải về (đã qua kiểm tra PoToken),
 * khóa theo `${videoId}|${lang gốc}|${tlang}`. Đây là nguồn tin cậy nhất.
 */
const capturedBodies = new Map<string, unknown>();
const bodyKey = (v: string, lang: string, tlang: string) => `${v}|${lang.toLowerCase().split('-')[0]}|${tlang}`;

function noteBody(url: string, text: string) {
  try {
    const u = new URL(url, location.origin);
    if (!u.pathname.includes('/api/timedtext') || !text.trim()) return;
    // Player có thể dùng json3, srv3 hoặc srv1 tùy thử nghiệm của YouTube → nhận mọi định dạng.
    const j = parseTimedtext(text);
    if (!j) return;
    capturedBodies.set(bodyKey(u.searchParams.get('v') ?? '', u.searchParams.get('lang') ?? '', u.searchParams.get('tlang') ?? ''), j);
  } catch {
    /* bỏ qua */
  }
}

// --- Theo dõi fetch / XHR ---
const origFetch = window.fetch;
window.fetch = function (this: typeof globalThis, input: RequestInfo | URL, init?: RequestInit) {
  let url = '';
  try {
    url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    noteTimedtext(url);
  } catch {
    /* bỏ qua */
  }
  const p = origFetch.call(this, input, init);
  if (url.includes('/api/timedtext')) {
    p.then((res) => res.clone().text().then((t) => noteBody(url, t))).catch(() => {});
  }
  return p;
} as typeof fetch;

const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
  try {
    const s = String(url);
    noteTimedtext(s);
    if (s.includes('/api/timedtext')) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') noteBody(s, this.responseText);
          else if (this.responseType === 'arraybuffer' && this.response) noteBody(s, new TextDecoder().decode(this.response));
        } catch {
          /* bỏ qua */
        }
      });
    }
  } catch {
    /* bỏ qua */
  }
  return (origOpen as any).call(this, method, url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

function getPlayer(): AnyPlayer | null {
  return document.getElementById('movie_player') as AnyPlayer | null;
}

function getPlayerInfo(): PlayerInfo | null {
  const p = getPlayer();
  let resp: any = null;
  try {
    resp = p?.getPlayerResponse?.();
  } catch {
    /* bỏ qua */
  }
  if (!resp) resp = (window as any).ytInitialPlayerResponse;
  const videoId: string | undefined = resp?.videoDetails?.videoId ?? p?.getVideoData?.()?.video_id;
  if (!resp || !videoId) return null;
  // Tránh dùng response cũ khi SPA đã chuyển video.
  const current = p?.getVideoData?.()?.video_id;
  if (current && current !== videoId) return null;
  const tl = resp?.captions?.playerCaptionsTracklistRenderer;
  const list: any[] = tl?.captionTracks ?? [];
  const defIdx = defaultCaptionIndex(p, tl);
  const tracks: CaptionTrackInfo[] = list.map((t, i) => ({
    baseUrl: String(t.baseUrl ?? ''),
    languageCode: String(t.languageCode ?? ''),
    kind: String(t.kind ?? ''),
    name: t.name?.simpleText ?? t.name?.runs?.map((r: any) => r.text).join('') ?? t.languageCode,
    vssId: String(t.vssId ?? ''),
    isTranslatable: !!t.isTranslatable,
    isDefault: i === defIdx,
  }));
  return {
    videoId,
    title: resp?.videoDetails?.title ?? document.title,
    tracks,
    isLive: !!resp?.videoDetails?.isLive,
  };
}

/**
 * Chỉ số phụ đề mặc định theo audio đang phát. Video lồng tiếng tự động có một track ASR
 * cho mỗi bản lồng tiếng; YouTube chỉ trả nội dung ASR khớp audio, nên phải chọn đúng track này.
 */
function defaultCaptionIndex(p: AnyPlayer | null, tl: any): number {
  const audio: any[] = tl?.audioTracks ?? [];
  if (!audio.length) return -1;
  let cur: string | undefined;
  try {
    const a = p?.getAudioTrack?.();
    cur = a?.id ?? a?.Hc?.id;
  } catch {
    /* bỏ qua */
  }
  const byId = cur ? audio.find((a) => a?.audioTrackId === cur) : undefined;
  const at = byId ?? audio[tl?.defaultAudioTrackIndex ?? 0] ?? audio[0];
  const idx = at?.defaultCaptionTrackIndex ?? at?.captionTrackIndices?.[0];
  return typeof idx === 'number' ? idx : -1;
}

function buildUrl(base: string, languageCode: string, tlang?: string, track?: { kind?: string }): string {
  const u = new URL(base, location.origin);
  u.searchParams.set('fmt', 'json3');
  u.searchParams.set('lang', languageCode);
  if (track?.kind === 'asr') u.searchParams.set('kind', 'asr');
  else if (track) u.searchParams.delete('kind');
  if (tlang) u.searchParams.set('tlang', tlang);
  else u.searchParams.delete('tlang');
  return u.toString();
}

async function tryFetchJson(url: string): Promise<unknown | null> {
  const res = await origFetch(url, { credentials: 'include' });
  if (!res.ok) return null;
  return parseTimedtext(await res.text());
}

/** Đổi định dạng của một URL timedtext (giữ nguyên pot và các tham số khác). */
function withFmt(url: string, fmt: string | null): string {
  const u = new URL(url, location.origin);
  if (fmt) u.searchParams.set('fmt', fmt);
  else u.searchParams.delete('fmt');
  return u.toString();
}

// ---------- Dự phòng: bảng "Hiện bản chép lời" (youtubei get_transcript) ----------
function findTranscriptParams(root: unknown): string | null {
  const stack: unknown[] = [root];
  let guard = 0;
  while (stack.length && guard++ < 300000) {
    const o = stack.pop();
    if (!o || typeof o !== 'object') continue;
    const ep = (o as any).getTranscriptEndpoint;
    if (ep?.params) return String(ep.params);
    for (const v of Array.isArray(o) ? o : Object.values(o)) if (v && typeof v === 'object') stack.push(v);
  }
  return null;
}

function watchData(videoId: string): unknown[] {
  const out: unknown[] = [];
  const flexy = document.querySelector('ytd-watch-flexy') as any;
  for (const d of [flexy?.data, flexy?.__data?.data, (window as any).ytInitialData]) {
    if (!d) continue;
    const vid = d?.currentVideoEndpoint?.watchEndpoint?.videoId;
    if (!vid || vid === videoId) out.push(d);
  }
  return out;
}

async function sapisidHash(): Promise<string | null> {
  const sid = document.cookie.match(/(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID)=([^;]+)/)?.[1];
  if (!sid || !crypto?.subtle) return null;
  const ts = Math.floor(Date.now() / 1000);
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${ts} ${sid} ${location.origin}`));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `SAPISIDHASH ${ts}_${hex}`;
}

async function loadTranscript(videoId: string): Promise<unknown | null> {
  const params = watchData(videoId).map(findTranscriptParams).find(Boolean);
  const cfg = (window as any).ytcfg;
  const context = cfg?.get?.('INNERTUBE_CONTEXT');
  if (!params || !context) return null;
  const key = cfg.get('INNERTUBE_API_KEY');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-youtube-client-name': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME') ?? 1),
    'x-youtube-client-version': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_VERSION') ?? context?.client?.clientVersion ?? ''),
  };
  const auth = await sapisidHash();
  if (auth) {
    headers.authorization = auth;
    headers['x-origin'] = location.origin;
    const sess = cfg.get('SESSION_INDEX');
    if (sess != null) headers['x-goog-authuser'] = String(sess);
  }
  try {
    const res = await origFetch(`/youtubei/v1/get_transcript?prettyPrint=false${key ? `&key=${key}` : ''}`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context, params }),
    });
    if (!res.ok) return null;
    return transcriptToJson3(await res.json());
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const adShowing = () => !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting');

/**
 * Bật phụ đề trên player trong giây lát để player tự phát sinh request timedtext hợp lệ
 * (kèm PoToken). Chờ qua quảng cáo nếu có. Sau đó khôi phục trạng thái CC của người dùng.
 */
async function captureViaPlayer(videoId: string, languageCode: string, timeoutMs = 25000): Promise<string | null> {
  if (seenTimedtext.get(videoId)) return seenTimedtext.get(videoId)!;
  const p = getPlayer();
  if (!p) return null;
  const btn = () => document.querySelector<HTMLButtonElement>('.ytp-subtitles-button');
  const wasOn = btn()?.getAttribute('aria-pressed') === 'true';
  const deadline = Date.now() + timeoutMs;
  let attempts = 0;
  let turnedOn = false;
  while (Date.now() < deadline && !seenTimedtext.get(videoId)) {
    if (!adShowing() && p.getVideoData?.()?.video_id === videoId && attempts < 4) {
      attempts++;
      try {
        p.loadModule?.('captions');
        p.setOption?.('captions', 'track', { languageCode });
      } catch {
        /* bỏ qua */
      }
      const b = btn();
      if (b && b.getAttribute('aria-pressed') !== 'true') {
        b.click();
        turnedOn = true;
      }
      await sleep(1500);
    } else await sleep(500);
  }
  if (!wasOn && turnedOn) {
    await sleep(300);
    const b = btn();
    if (b?.getAttribute('aria-pressed') === 'true') b.click();
  }
  return seenTimedtext.get(videoId) ?? null;
}

async function loadCaptions(req: Extract<HookRequest, { kind: 'captions' }>): Promise<HookResponse> {
  const ok = (json: unknown): HookResponse => ({ kind: 'captions', ok: true, json });
  const fromPlayer = () => capturedBodies.get(bodyKey(req.videoId, req.languageCode, req.tlang ?? ''));
  const info = getPlayerInfo();
  const track = info?.tracks.find((t) => t.baseUrl === req.baseUrl);
  if (fromPlayer()) return ok(fromPlayer());
  const tryUrl = async (base: string, kind?: string) => {
    try {
      return await tryFetchJson(buildUrl(base, req.languageCode, req.tlang, { kind: kind ?? track?.kind ?? '' }));
    } catch {
      return null;
    }
  };
  // 1) URL có PoToken mà player đã dùng trước đó.
  const seen = seenTimedtext.get(req.videoId);
  if (seen) {
    const j = await tryUrl(seen);
    if (j) return ok(j);
  }
  // 2) baseUrl trực tiếp (một số video không yêu cầu PoToken).
  const direct = await tryUrl(req.baseUrl);
  if (direct) return ok(direct);
  // 3) Kích hoạt player để có URL hợp lệ.
  const captured = await captureViaPlayer(req.videoId, req.languageCode);
  if (fromPlayer()) return ok(fromPlayer());
  if (captured) {
    const j = (await tryUrl(captured)) ?? (await tryUrl(captured, 'asr')) ?? (await tryUrl(captured, ''));
    if (j) return ok(j);
    // Nguyên văn URL player đã dùng (đúng fmt + pot), rồi srv3.
    for (const u of [captured, withFmt(captured, 'srv3')]) {
      const k = await tryFetchJson(u).catch(() => null);
      if (k) return ok(k);
    }
  }
  await sleep(800);
  if (fromPlayer()) return ok(fromPlayer());
  // 4) Bản chép lời (chỉ dùng được khi không cần YouTube dịch: transcript là ngôn ngữ gốc).
  if (!req.tlang) {
    const t = await loadTranscript(req.videoId);
    if (t) return ok(t);
  }
  return {
    kind: 'captions',
    ok: false,
    error: captured ? 'YouTube không trả nội dung phụ đề (đã thử timedtext json3/srv3 và bản chép lời)' : 'Không kích hoạt được phụ đề trên player',
  };
}

window.addEventListener('message', async (ev: MessageEvent) => {
  if (ev.source !== window) return;
  const msg = ev.data as BridgeEnvelope;
  if (!msg || msg.channel !== BRIDGE || msg.dir !== 'toHook') return;
  const req = msg.payload as HookRequest;
  let payload: HookResponse;
  if (req.kind === 'player') payload = { kind: 'player', info: getPlayerInfo() };
  else if (req.kind === 'captions') payload = await loadCaptions(req);
  else return;
  const out: BridgeEnvelope = { channel: BRIDGE, dir: 'toContent', id: msg.id, payload };
  window.postMessage(out, '*');
});
