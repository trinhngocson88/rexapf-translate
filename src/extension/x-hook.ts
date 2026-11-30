/**
 * Chạy trong MAIN world của x.com:
 *  - ghi lại master playlist (m3u8) mà player X tải cho từng video,
 *  - ghi lại URL m3u8 trong dữ liệu tweet (GraphQL) để tự tải khi player chưa tải,
 *  - tải file từ video.twimg.com hộ content script (CDN chỉ cho phép origin x.com).
 */
import { BRIDGE, type BridgeEnvelope, type HookRequest, type HookResponse } from '../shared/bridge.ts';
import { isMasterPlaylist, xMediaId } from '../shared/hls.ts';

const masters = new Map<string, { url: string; text: string }>();
const masterUrls = new Map<string, string>();
const MAX = 200;

function remember<T>(m: Map<string, T>, k: string, v: T) {
  m.delete(k);
  m.set(k, v);
  if (m.size > MAX) m.delete(m.keys().next().value!);
}

const isM3u8 = (u: string) => /video\.twimg\.com\/.+\.m3u8/.test(u);
const isApi = (u: string) => /\/i\/api\/|\/graphql\//.test(u);

function noteText(url: string, text: string) {
  try {
    if (isM3u8(url)) {
      const id = xMediaId(url);
      if (id && isMasterPlaylist(text)) remember(masters, id, { url: new URL(url, location.href).href, text });
    } else if (isApi(url) && text.includes('video.twimg.com')) {
      const re = /https:(?:\\?\/){2}video\.twimg\.com(?:\\?\/)[^"\s]+?\.m3u8[^"\s]*/g;
      for (const m of text.match(re) ?? []) {
        const u = m.replace(/\\\//g, '/').replace(/\\u0026/g, '&');
        const id = xMediaId(u);
        // Master playlist nằm ở /pl/<tên>.m3u8 (không phải /pl/avc1/… hay /pl/mp4a/…).
        if (id && /\/pl\/[^/]+\.m3u8/.test(u) && !masterUrls.has(id)) remember(masterUrls, id, u);
      }
    }
  } catch {
    /* bỏ qua */
  }
}

const origFetch = window.fetch;
window.fetch = function (this: typeof globalThis, input: RequestInfo | URL, init?: RequestInit) {
  let url = '';
  try {
    url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  } catch {
    /* bỏ qua */
  }
  const p = origFetch.call(this, input, init);
  if (isM3u8(url) || isApi(url)) p.then((r) => r.clone().text().then((t) => noteText(url, t))).catch(() => {});
  return p;
} as typeof fetch;

const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
  const s = String(url);
  if (isM3u8(s) || isApi(s)) {
    this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') noteText(s, this.responseText);
        else if (this.responseType === 'json' && this.response) noteText(s, JSON.stringify(this.response));
        else if (this.responseType === 'arraybuffer' && this.response) noteText(s, new TextDecoder().decode(this.response));
      } catch {
        /* bỏ qua */
      }
    });
  }
  return (origOpen as any).call(this, method, url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

async function fetchCdn(url: string): Promise<Response> {
  const u = new URL(url, location.href);
  if (u.protocol !== 'https:' || u.hostname !== 'video.twimg.com') throw new Error('URL không hợp lệ');
  const r = await origFetch(u.href, { credentials: 'omit' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}
const fetchText = async (url: string) => (await fetchCdn(url)).text();
const fetchBytes = async (url: string) => (await fetchCdn(url)).arrayBuffer();

async function getMaster(mediaId: string) {
  const hit = masters.get(mediaId);
  if (hit) return hit;
  const url = masterUrls.get(mediaId);
  if (!url) return null;
  const text = await fetchText(url).catch(() => '');
  if (!isMasterPlaylist(text)) return null;
  const m = { url, text };
  remember(masters, mediaId, m);
  return m;
}

window.addEventListener('message', async (ev: MessageEvent) => {
  if (ev.source !== window) return;
  const msg = ev.data as BridgeEnvelope;
  if (!msg || msg.channel !== BRIDGE || msg.dir !== 'toHook') return;
  const req = msg.payload as HookRequest;
  let payload: HookResponse | null = null;
  if (req.kind === 'hls') payload = { kind: 'hls', master: await getMaster(req.mediaId) };
  else if (req.kind === 'fetchText') {
    payload = await fetchText(req.url).then(
      (text) => ({ kind: 'fetchText', ok: true, text }) as const,
      (e) => ({ kind: 'fetchText', ok: false, error: String((e as Error)?.message ?? e) }) as const,
    );
  } else if (req.kind === 'fetchBytes') {
    payload = await fetchBytes(req.url).then(
      (bytes) => ({ kind: 'fetchBytes', ok: true, bytes }) as const,
      (e) => ({ kind: 'fetchBytes', ok: false, error: String((e as Error)?.message ?? e) }) as const,
    );
  }
  if (!payload) return;
  const out: BridgeEnvelope = { channel: BRIDGE, dir: 'toContent', id: msg.id, payload };
  window.postMessage(out, '*');
});
