/**
 * Service worker: gọi LLM / backend để dịch, và đọc thuyết minh bằng chrome.tts
 * (giọng miễn phí có sẵn của Chrome/hệ điều hành, không cần user-gesture trên trang).
 */
import { getSecrets, getSettings } from '../shared/storage.ts';
import { translateRobust } from '../shared/translate.ts';
import type { BgMessage, TranslateRequest, TranslateResult, TtsResult, Usage } from '../shared/types.ts';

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

chrome.runtime.onMessage.addListener((msg: BgMessage, _sender, sendResponse) => {
  const run = async () => {
    switch (msg.type) {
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
