/**
 * Service worker: gọi LLM / backend để dịch, và đọc thuyết minh bằng chrome.tts
 * (giọng miễn phí có sẵn của Chrome/hệ điều hành, không cần user-gesture trên trang).
 */
import { getSecrets, getSettings } from '../shared/storage.ts';
import { translateRobust } from '../shared/translate.ts';
import type { BgMessage, SynthResult, TranslateRequest, TranslateResult, TtsResult, Usage, VieneuVoice } from '../shared/types.ts';
import { audioCacheKey, cleanForTts, mapVieneuError, speechBody, VIENEU_ORIGIN } from '../shared/vieneu.ts';
import { AUDIO_CACHE, MAX_AUDIO_ENTRIES } from './audio-cache.ts';

let currentUtterance = 0;

function speak(msg: Extract<BgMessage, { type: 'tts.speak' }>): Promise<TtsResult> {
  const id = ++currentUtterance;
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (event: string, error?: string) => {
      if (done) return;
      done = true;
      resolve({ ok: event === 'end', event, ms: Date.now() - t0, error });
    };
    const opts: chrome.tts.TtsOptions = {
      lang: msg.lang,
      rate: Math.min(10, Math.max(0.1, msg.rate)),
      pitch: msg.pitch,
      volume: msg.volume,
      enqueue: false,
      onEvent: (e) => {
        if (id !== currentUtterance && e.type !== 'end') return finish('interrupted');
        if (e.type === 'end') finish('end');
        else if (e.type === 'interrupted' || e.type === 'cancelled') finish(e.type);
        else if (e.type === 'error') finish('error', e.errorMessage);
      },
    };
    if (msg.voiceName) opts.voiceName = msg.voiceName;
    chrome.tts.speak(msg.text, opts, () => {
      if (chrome.runtime.lastError) finish('error', chrome.runtime.lastError.message);
    });
    // Chặn treo vô hạn nếu engine không bắn sự kiện.
    setTimeout(() => finish('timeout'), 30000);
  });
}

async function translate(req: TranslateRequest): Promise<TranslateResult> {
  const [settings, secrets] = await Promise.all([getSettings(), getSecrets()]);
  try {
    if (settings.mode === 'server') {
      if (!secrets.licenseKey) return { ok: false, error: 'Chưa nhập License key (Tùy chọn → Tài khoản)' };
      const res = await fetch(`${settings.serverUrl.replace(/\/+$/, '')}/v1/translate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${secrets.licenseKey}` },
        body: JSON.stringify(req),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: json.error ?? `Server HTTP ${res.status}` };
      return { ok: true, translations: json.translations, usage: json.usage as Usage };
    }
    if (!settings.llmBaseUrl || !settings.llmModel) return { ok: false, error: 'Chưa cấu hình API LLM (Tùy chọn)' };
    const translations = await translateRobust(req, {
      baseUrl: settings.llmBaseUrl,
      apiKey: secrets.llmApiKey,
      model: settings.llmModel,
    });
    return { ok: true, translations };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

async function testConnection(): Promise<{ ok: boolean; message: string }> {
  const r = await translate({
    items: [{ text: 'Hello everyone, welcome back to my channel!', dur: 3 }],
    sourceLang: 'en',
    targetLang: (await getSettings()).targetLang,
    context: [],
  });
  return r.ok ? { ok: true, message: `OK: "${r.translations[0]}"` } : { ok: false, message: r.error };
}

async function account(): Promise<unknown> {
  const [settings, secrets] = await Promise.all([getSettings(), getSecrets()]);
  const res = await fetch(`${settings.serverUrl.replace(/\/+$/, '')}/v1/me`, {
    headers: { authorization: `Bearer ${secrets.licenseKey}` },
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: json.error ?? `HTTP ${res.status}` };
  return { ok: true, ...json };
}

// ================= VieNeu TTS (khách tự nhập key) =================

const vieneuBase = async () => (await getSettings()).vieneuBaseUrl.replace(/\/+$/, '');

async function vieneuHeaders(): Promise<Record<string, string> | null> {
  const { vieneuApiKey } = await getSecrets();
  return vieneuApiKey ? { authorization: `Bearer ${vieneuApiKey}`, 'content-type': 'application/json' } : null;
}

// ---- Offscreen document để phát audio ----
let creatingOffscreen: Promise<void> | null = null;
async function ensureOffscreen() {
  const url = chrome.runtime.getURL('offscreen/offscreen.html');
  const ctx = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT], documentUrls: [url] });
  if (ctx.length) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({ url, reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK], justification: 'Phát giọng thuyết minh VieNeu' })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}
async function offscreen<T>(payload: Record<string, unknown>): Promise<T> {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', ...payload }) as Promise<T>;
}

// ---- Cache audio + thời lượng ----
const durationIndex = new Map<string, number>(); // key → giây (bộ nhớ, đỡ phải đo lại)
const inflight = new Map<string, Promise<SynthResult>>();
let cacheWrites = 0;

async function trimAudioCache() {
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  const extra = keys.length - MAX_AUDIO_ENTRIES;
  for (let i = 0; i < extra; i++) await cache.delete(keys[i]!); // keys() theo thứ tự chèn → xóa cũ nhất
}

async function measure(key: string): Promise<number | null> {
  const known = durationIndex.get(key);
  if (known) return known;
  const r = await offscreen<{ ok: boolean; duration?: number }>({ type: 'probe', key }).catch(() => null);
  if (!r?.ok || !r.duration) return null;
  durationIndex.set(key, r.duration);
  return r.duration;
}

async function synthOnce(text: string, voice: string): Promise<SynthResult> {
  const headers = await vieneuHeaders();
  if (!headers) return { ok: false, fatal: true, error: 'Chưa nhập API key VieNeu (Cài đặt → Giọng đọc)' };
  const base = await vieneuBase();
  if (base.startsWith('https://api.vieneu.io') && !(await chrome.permissions.contains({ origins: [VIENEU_ORIGIN] })))
    return { ok: false, fatal: true, error: 'Chưa cấp quyền truy cập api.vieneu.io (mở Cài đặt → Lưu)' };
  const key = await audioCacheKey(voice, text);
  const cache = await caches.open(AUDIO_CACHE);
  if (await cache.match(key)) {
    const duration = await measure(key);
    if (duration) return { ok: true, url: key, duration, cached: true, chars: 0 };
    await cache.delete(key); // file hỏng → tạo lại
  }
  let res: Response;
  try {
    res = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers,
      body: JSON.stringify(speechBody(text, voice)),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e: any) {
    return { ok: false, fatal: false, error: `Không kết nối được VieNeu: ${e?.message ?? e}` };
  }
  if (!res.ok) return mapVieneuError(res.status, await res.text().catch(() => ''), res.headers.get('retry-after'));
  const blob = await res.blob();
  if (blob.size < 200) return { ok: false, fatal: false, error: 'VieNeu trả audio rỗng' };
  await cache.put(key, new Response(blob, { headers: { 'content-type': res.headers.get('content-type') ?? 'audio/mpeg' } }));
  if (++cacheWrites % 50 === 0) void trimAudioCache();
  const duration = await measure(key);
  if (!duration) return { ok: false, fatal: false, error: 'Không đọc được thời lượng audio' };
  return { ok: true, url: key, duration, cached: false, chars: text.length };
}

/** Tạo (hoặc lấy từ cache) audio cho một câu. Gộp các yêu cầu trùng đang chạy. */
async function synth(rawText: string, voiceOverride?: string): Promise<SynthResult> {
  const text = cleanForTts(rawText);
  if (!text) return { ok: false, fatal: false, error: 'Câu rỗng' };
  const voice = voiceOverride || (await getSettings()).vieneuVoice || 'Ban Mai';
  const id = `${voice}|${text}`;
  let p = inflight.get(id);
  if (!p) {
    p = synthOnce(text, voice).finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}

let playSeq = 0;
async function playAudio(url: string, rate: number, volume: number): Promise<TtsResult> {
  const id = ++playSeq;
  const r = await offscreen<TtsResult>({ type: 'play', key: url, rate, volume }).catch(
    (e) => ({ ok: false, event: 'error', ms: 0, error: String(e?.message ?? e) }) as TtsResult,
  );
  return id === playSeq ? r : { ...r, ok: false, event: 'interrupted' };
}
async function stopAudio() {
  playSeq++;
  const ctx = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (ctx.length) await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' }).catch(() => {});
}

// ---- Danh sách giọng (lưu 24h) ----
async function listVoices(refresh = false): Promise<{ ok: boolean; voices?: VieneuVoice[]; error?: string }> {
  const c = await chrome.storage.local.get('vieneuVoices');
  const cached = c.vieneuVoices as { at: number; voices: VieneuVoice[]; withKey: boolean } | undefined;
  const headers = (await vieneuHeaders()) ?? {};
  const withKey = !!headers.authorization;
  if (!refresh && cached && Date.now() - cached.at < 86400e3 && cached.withKey === withKey) return { ok: true, voices: cached.voices };
  try {
    const res = await fetch(`${await vieneuBase()}/voices?engine=v4`, { headers, signal: AbortSignal.timeout(15000) });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: mapVieneuError(res.status, JSON.stringify(j), null).error, voices: cached?.voices };
    if (j.error && !j.voices?.length) return { ok: false, error: j.error, voices: cached?.voices };
    const voices: VieneuVoice[] = (j.voices ?? []).map((v: any) => ({
      id: v.id,
      name: v.name,
      description: v.description,
      gender: v.gender,
      region: v.region,
      kind: v.kind === 'cloned' ? 'cloned' : 'catalog',
    }));
    await chrome.storage.local.set({ vieneuVoices: { at: Date.now(), voices, withKey } });
    return { ok: true, voices };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e), voices: cached?.voices };
  }
}

async function vieneuAccount(): Promise<unknown> {
  const headers = await vieneuHeaders();
  if (!headers) return { ok: false, error: 'Chưa nhập API key VieNeu' };
  const res = await fetch(`${await vieneuBase()}/balance`, { headers, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  if (!res.ok) return { ok: false, error: mapVieneuError(res.status, text, null).error };
  const j = JSON.parse(text);
  return { ok: true, remaining: j.remaining, spendable: j.spendableTokens, total: j.totalRemainingTokens, plan: j.plan };
}

chrome.runtime.onMessage.addListener((msg: BgMessage & { target?: string }, _sender, sendResponse) => {
  if (msg?.target === 'offscreen') return false; // dành cho offscreen document
  const run = async () => {
    switch (msg.type) {
      case 'vieneu.synth':
        return synth(msg.text, msg.voice);
      case 'audio.play':
        return playAudio(msg.url, msg.rate, msg.volume);
      case 'audio.stop':
        await stopAudio();
        return { ok: true };
      case 'vieneu.voices':
        return listVoices(msg.refresh);
      case 'vieneu.account':
        return vieneuAccount().catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      case 'vieneu.preview': {
        const r = await synth(msg.text, msg.voice);
        if (!r.ok) return r;
        const p = await playAudio(r.url, msg.rate, msg.volume);
        return { ...p, cached: r.cached, duration: r.duration };
      }
      case 'vieneu.clearCache':
        await caches.delete(AUDIO_CACHE);
        durationIndex.clear();
        return { ok: true };
      case 'translate':
        return translate(msg.req);
      case 'tts.speak':
        return speak(msg);
      case 'tts.stop':
        currentUtterance++;
        chrome.tts.stop();
        return { ok: true };
      case 'testConnection':
        return testConnection();
      case 'account':
        return account().catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      default:
        return { ok: false, error: 'unknown message' };
    }
  };
  run().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
  return true;
});

chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
});
