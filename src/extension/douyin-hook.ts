/**
 * Chạy trong MAIN world của douyin.com:
 *  - ghi lại aweme trong phản hồi API web (feed, chi tiết, tìm kiếm, trang cá nhân…),
 *  - đọc aweme trong dữ liệu SSR của trang (self.__pace_f) khi mở thẳng /video/<id> hoặc ?modal_id=.
 */
import { BRIDGE, type BridgeEnvelope, type HookRequest, type HookResponse } from '../shared/bridge.ts';
import { collectDouyinAwemes, type DouyinAweme } from '../shared/douyin.ts';

const seen = new Map<string, DouyinAweme>();
const MAX = 300;

function remember(a: DouyinAweme) {
  const old = seen.get(a.awemeId);
  // Bản có luồng audio riêng tốt hơn bản thiếu.
  if (old && old.audio.length && !a.audio.length) return;
  seen.delete(a.awemeId);
  seen.set(a.awemeId, a);
  if (seen.size > MAX) seen.delete(seen.keys().next().value!);
}

const isApi = (u: string) => /\/aweme\/v\d+\/web\//.test(u);

function ingest(text: string) {
  if (!text || text.length < 200 || !text.includes('aweme_id')) return;
  try {
    for (const a of collectDouyinAwemes(JSON.parse(text))) remember(a);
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
  if (isApi(url)) p.then((r) => r.clone().text().then(ingest)).catch(() => {});
  return p;
} as typeof fetch;

const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
  if (isApi(String(url))) {
    this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') ingest(this.responseText);
        else if (this.responseType === 'json' && this.response) ingest(JSON.stringify(this.response));
      } catch {
        /* bỏ qua */
      }
    });
  }
  return (origOpen as any).call(this, method, url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

/** SSR: chuỗi JSON đã mã hóa URL trong self.__pace_f, chứa app.videoDetail (camelCase). */
let paceLen = -1;
let paceText = '';
function scanPace(id: string): DouyinAweme | null {
  const f: unknown[] = (self as any).__pace_f ?? [];
  if (!Array.isArray(f)) return null;
  if (f.length !== paceLen) {
    paceLen = f.length;
    paceText = f.map((x) => (Array.isArray(x) ? String(x[1] ?? '') : '')).join('');
  }
  const text = paceText;
  const at = text.indexOf(`%22awemeId%22%3A%22${id}%22`);
  if (at < 0) return null;
  // Dữ liệu nằm trong khối văn bản RSC `<id>:T<độ dài hex>,<nội dung mã hóa URL>` (nội dung toàn ASCII).
  const re = /\d+:T([0-9a-f]+),/g;
  let s = -1;
  let e = -1;
  for (let m: RegExpExecArray | null; (m = re.exec(text)) && m.index < at; ) {
    const start = m.index + m[0].length;
    const end = start + parseInt(m[1]!, 16);
    if (start <= at && at < end) {
      s = start;
      e = end;
    }
    re.lastIndex = Math.max(re.lastIndex, Math.min(end, at));
  }
  if (s < 0) return null;
  try {
    const obj = JSON.parse(decodeURIComponent(text.slice(s, e)));
    for (const a of collectDouyinAwemes(obj)) remember(a);
  } catch {
    /* bỏ qua */
  }
  return seen.get(id) ?? null;
}

/** Chưa thấy trong API / SSR → tự gọi API chi tiết (SDK bảo mật của trang tự ký yêu cầu qua fetch). */
const inflight = new Map<string, Promise<DouyinAweme | null>>();
function fetchDetail(id: string): Promise<DouyinAweme | null> {
  let p = inflight.get(id);
  if (p) return p;
  const q = new URLSearchParams({
    device_platform: 'webapp',
    aid: '6383',
    channel: 'channel_pc_web',
    aweme_id: id,
    pc_client_type: '1',
    version_code: '190500',
    version_name: '19.5.0',
    cookie_enabled: 'true',
    platform: 'PC',
  });
  p = window
    .fetch(`/aweme/v1/web/aweme/detail/?${q}`, { credentials: 'include' })
    .then((r) => r.text())
    .then((t) => {
      ingest(t);
      return seen.get(id) ?? null;
    })
    .catch(() => null)
    .finally(() => setTimeout(() => inflight.delete(id), 3000));
  inflight.set(id, p);
  return p;
}

async function lookup(id: string): Promise<DouyinAweme | null> {
  return seen.get(id) ?? scanPace(id) ?? (await fetchDetail(id));
}

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window) return;
  const msg = ev.data as BridgeEnvelope;
  if (!msg || msg.channel !== BRIDGE || msg.dir !== 'toHook') return;
  const req = msg.payload as HookRequest;
  if (req.kind !== 'douyinAweme') return;
  void lookup(req.awemeId).then((aweme) => {
    const payload: HookResponse = { kind: 'douyinAweme', aweme };
    const out: BridgeEnvelope = { channel: BRIDGE, dir: 'toContent', id: msg.id, payload };
    window.postMessage(out, '*');
  });
});
