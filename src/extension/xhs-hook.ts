/**
 * Chạy trong MAIN world của xiaohongshu.com / rednote.com:
 *  - đọc thông tin video của ghi chú từ window.__INITIAL_STATE__ (trang chi tiết, popup từ feed),
 *  - ghi lại note_card trong phản hồi API feed (khi state chưa có ghi chú đó).
 */
import { BRIDGE, type BridgeEnvelope, type HookRequest, type HookResponse } from '../shared/bridge.ts';
import { extractXhsNote, unref, type XhsNote } from '../shared/xhs.ts';

const fromApi = new Map<string, XhsNote>();
const MAX = 100;

function remember(n: XhsNote) {
  fromApi.delete(n.noteId);
  fromApi.set(n.noteId, n);
  if (fromApi.size > MAX) fromApi.delete(fromApi.keys().next().value!);
}

const isFeedApi = (u: string) => /\/api\/sns\/web\/v\d+\/feed\b/.test(u);

function noteApi(text: string) {
  try {
    const j = JSON.parse(text);
    for (const it of j?.data?.items ?? []) {
      const n = extractXhsNote(it?.note_card ?? it?.noteCard, it?.id);
      if (n?.noteId) remember(n);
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
  if (isFeedApi(url)) p.then((r) => r.clone().text().then(noteApi)).catch(() => {});
  return p;
} as typeof fetch;

const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
  if (isFeedApi(String(url))) {
    this.addEventListener('load', () => {
      try {
        if (this.responseType === '' || this.responseType === 'text') noteApi(this.responseText);
        else if (this.responseType === 'json' && this.response) noteApi(JSON.stringify(this.response));
      } catch {
        /* bỏ qua */
      }
    });
  }
  return (origOpen as any).call(this, method, url, ...rest);
} as typeof XMLHttpRequest.prototype.open;

function fromState(noteId: string): XhsNote | null {
  try {
    const st = (window as any).__INITIAL_STATE__;
    const map = unref(st?.note?.noteDetailMap) ?? {};
    const hit = unref(map[noteId]);
    return extractXhsNote(hit?.note, noteId);
  } catch {
    return null;
  }
}

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window) return;
  const msg = ev.data as BridgeEnvelope;
  if (!msg || msg.channel !== BRIDGE || msg.dir !== 'toHook') return;
  const req = msg.payload as HookRequest;
  let payload: HookResponse | null = null;
  if (req.kind === 'xhsNote') payload = { kind: 'xhsNote', note: fromState(req.noteId) ?? fromApi.get(req.noteId) ?? null };
  if (!payload) return;
  const out: BridgeEnvelope = { channel: BRIDGE, dir: 'toContent', id: msg.id, payload };
  window.postMessage(out, '*');
});
