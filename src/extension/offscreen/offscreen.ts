/**
 * Offscreen document (lý do AUDIO_PLAYBACK): phát audio giọng VieNeu ngoài trang YouTube
 * (không bị CSP/autoplay của YouTube chặn) và đo thời lượng audio.
 * Audio lấy từ CacheStorage của extension (background đã lưu sẵn).
 */
import { AUDIO_CACHE } from '../audio-cache.ts';

type Msg =
  | { target: 'offscreen'; type: 'probe'; key: string }
  | { target: 'offscreen'; type: 'play'; key: string; rate: number; volume: number }
  | { target: 'offscreen'; type: 'stop' };

const audio = new Audio();
audio.preservesPitch = true; // tăng tốc không bị "giọng chuột"
let objectUrl: string | null = null;
let finishCurrent: ((event: string) => void) | null = null;

async function blobUrl(key: string): Promise<string | null> {
  const cache = await caches.open(AUDIO_CACHE);
  const res = await cache.match(key);
  if (!res) return null;
  return URL.createObjectURL(await res.blob());
}

function stop(reason = 'interrupted') {
  audio.pause();
  finishCurrent?.(reason);
  finishCurrent = null;
}

async function probe(key: string): Promise<{ ok: boolean; duration?: number; error?: string }> {
  const url = await blobUrl(key);
  if (!url) return { ok: false, error: 'not cached' };
  const a = new Audio();
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      a.preload = 'metadata';
      a.onloadedmetadata = () => resolve(a.duration);
      a.onerror = () => reject(new Error('Không giải mã được audio'));
      a.src = url;
      setTimeout(() => reject(new Error('probe timeout')), 8000);
    });
    return Number.isFinite(duration) ? { ok: true, duration } : { ok: false, error: 'duration không xác định' };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function play(key: string, rate: number, volume: number): Promise<{ ok: boolean; event: string; ms: number; error?: string }> {
  stop();
  const url = await blobUrl(key);
  if (!url) return { ok: false, event: 'error', ms: 0, error: 'Audio chưa có trong cache' };
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = url;
  const t0 = performance.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (event: string, error?: string) => {
      if (done) return;
      done = true;
      audio.onended = audio.onerror = null;
      resolve({ ok: event === 'end', event, ms: Math.round(performance.now() - t0), error });
    };
    finishCurrent = finish;
    audio.onended = () => finish('end');
    audio.onerror = () => finish('error', 'Lỗi phát audio');
    audio.src = url;
    audio.playbackRate = Math.min(4, Math.max(0.5, rate));
    audio.volume = Math.min(1, Math.max(0, volume));
    audio.play().catch((e) => finish('error', String(e?.message ?? e)));
  });
}

chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  if (msg.type === 'stop') {
    stop();
    sendResponse({ ok: true });
    return false;
  }
  const p = msg.type === 'probe' ? probe(msg.key) : play(msg.key, msg.rate, msg.volume);
  p.then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
  return true;
});
