// E2E trên rednote.com THẬT (không đăng nhập): mở video từ feed, kiểm tra
//  (1) video có phụ đề XHS → đọc SRT, dịch, đọc;  (2) video không phụ đề → tải audio MP4 qua Range, nhận dạng (mock), dịch, đọc.
// LLM và RexAPF STT là máy chủ giả lập :8899. Chạy: npm run build && node e2e/live-xhs.mjs
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const EXT = join(dirname(fileURLToPath(import.meta.url)), '../dist/extension');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const stt = { calls: [] };
let llmCalls = 0;
const mock = http.createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', '*');
  if (req.method !== 'POST') return res.end();
  const parts = [];
  for await (const c of req) parts.push(c);
  const raw = Buffer.concat(parts);
  if (req.url.startsWith('/v1/audio/transcriptions')) {
    let rms = 0;
    const n = (raw.length - 44) / 2;
    for (let i = 0; i < n; i++) rms += (raw.readInt16LE(44 + 2 * i) / 32768) ** 2;
    const dur = n / 16000;
    stt.calls.push({ dur: +dur.toFixed(2), rms: +Math.sqrt(rms / n).toFixed(4), okWav: raw.readUInt32LE(24) === 16000, lang: new URL(req.url, 'http://x').searchParams.get('language') });
    const k = stt.calls.length;
    const segments = [];
    for (let t = 0.3, i = 1; t + 1.5 < dur; t += 4, i++) segments.push({ id: i, start: t, end: t + 2.2, text: `语音第${k}段第${i}句。`, language: 'zh' });
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ text: '', language: 'zh', duration: dur, segments, remaining_seconds: 7000 }));
  }
  const j = JSON.parse(raw.toString());
  const lines = JSON.parse(j.messages[1].content.split('lines:\n')[1]);
  llmCalls++;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t: lines.map((l) => `VI: ${l.text}`) }) } }] }));
});
await new Promise((r) => mock.listen(8899, r));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  pipe: true,
  enableExtensions: [EXT],
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=1280,900'],
});
const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'))).worker();
await sw.evaluate(async () => {
  const cur = (await chrome.storage.sync.get('settings')).settings ?? {};
  await chrome.storage.sync.set({ settings: { ...cur, llmBaseUrl: 'http://localhost:8899/v1', llmModel: 'mock', mode: 'direct', targetLang: 'vi', rexapfBaseUrl: 'http://localhost:8899' } });
  await chrome.storage.local.set({ secrets: { rexapfApiKey: 'sk_test_stt' } });
  globalThis.__spoken = [];
  chrome.tts.speak = (text, opts, cb) => {
    globalThis.__spoken.push({ text, lang: opts.lang });
    setTimeout(() => opts.onEvent?.({ type: 'end' }), Math.min(2500, text.length * 60));
    cb?.();
  };
});
for (const p of await browser.pages()) if (p.url().startsWith('chrome-extension://')) await p.close();

const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
await page.setViewport({ width: 1280, height: 900 });
const media = [];
page.on('request', (r) => {
  const u = r.url();
  if (/\.mp4/.test(u) && /stream/.test(u)) media.push({ host: new URL(u).hostname, range: r.headers().range ?? '' });
});
await page.goto('https://www.rednote.com/explore', { waitUntil: 'networkidle2', timeout: 60000 });

const status = () =>
  sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: ['https://www.rednote.com/*', 'https://www.xiaohongshu.com/*'] });
    try {
      return await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' });
    } catch (e) {
      return { error: String(e) };
    }
  });

/** Lấy danh sách video trong feed + có phụ đề không (đọc state feed). */
const cards = await page.evaluate(() => {
  const f = window.__INITIAL_STATE__?.feed?.feeds;
  const arr = f?._value ?? f?.value ?? f ?? [];
  return arr.filter((x) => x.noteCard?.type === 'video').map((x) => x.id);
});
console.log('video cards', cards.length);

async function openCard(k) {
  await page.evaluate((k) => {
    const c = [...document.querySelectorAll('section.note-item')].filter((s) => s.querySelector('.play-icon'))[k];
    if (!c) return;
    c.scrollIntoView({ block: 'center' });
    c.querySelector('a.cover').click();
  }, k);
  await new Promise((r) => setTimeout(r, 2500));
  // Player XHS có thể bắt đầu tắt tiếng/âm lượng 0 → bật tiếng và phát.
  await page.evaluate(() => {
    const v = document.querySelector('#noteContainer video, video');
    if (v) { v.muted = false; v.volume = 1; v.play().catch(() => {}); }
  });
}
async function closeCard() {
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 1500));
}

const results = { sub: null, stt: null };
const NOSUB_NOTE = process.env.XHS_NOSUB ?? '6a068dd70000000006020ac1'; // vlog tiếng Hàn, không phụ đề
const nCards = await page.evaluate(() => [...document.querySelectorAll('section.note-item')].filter((s) => s.querySelector('.play-icon')).length);
for (let k = 0; k <= nCards && (!results.sub || !results.stt); k++) {
  await sw.evaluate(() => (globalThis.__spoken = []));
  const callsBefore = stt.calls.length;
  if (k < nCards) await openCard(k);
  else {
    // Feed không có video thiếu phụ đề → mở thẳng trang ghi chú đã biết.
    await page.goto(`https://www.rednote.com/discovery/item/${NOSUB_NOTE}`, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.evaluate(() => { const v = document.querySelector('video'); if (v) { v.muted = false; v.volume = 1; v.play().catch(() => {}); } });
  }
  const info = await page.evaluate(() => {
    const id = location.pathname.split('/').pop();
    const map = window.__INITIAL_STATE__?.note?.noteDetailMap;
    const m = map?._value ?? map ?? {};
    const n = m[id]?.note;
    let v2 = {};
    try { v2 = JSON.parse(n?.video?.mediaV2 ?? '{}'); } catch {}
    return { id, subs: Object.keys(v2.video?.subtitles ?? {}).length, voice: v2.video?.opaque1?.hasHumanVoice };
  });
  if (!/^[0-9a-f]{24}$/.test(info.id)) { await closeCard(); continue; } // popup không mở
  const kind = info.subs ? 'sub' : 'stt';
  if (results[kind]) { await closeCard(); continue; }
  console.log('open', k, JSON.stringify(info), kind);
  let st;
  let rewound = false;
  const msgs = [];
  for (let i = 0; i < 70; i++) {
    await new Promise((r) => setTimeout(r, 500));
    st = await status();
    if (st.videoId !== info.id) continue; // trạng thái cũ của video trước
    msgs.push(st.message);
    if (st.state === 'ready' && !rewound) {
      // Video có thể đã phát qua câu đầu trong lúc tải → tua về 0 (như người xem từ đầu).
      rewound = true;
      await page.evaluate(() => { const v = document.querySelector('#noteContainer video, video'); if (v) { v.currentTime = 0; v.play().catch(() => {}); } });
    }
    if (i % 6 === 0) console.log(' ', JSON.stringify({ state: st.state, msg: st.message, vid: st.videoId, cues: st.cues, tr: st.translated, sp: st.spoken, track: st.track?.name }));
    if (st.state === 'error' || st.state === 'nocaptions' || st.state === 'same-lang') break;
    if (st.spoken >= 2) break;
  }
  const spoken = (await sw.evaluate(() => globalThis.__spoken)).map((s) => s.text);
  const overlay = await page.evaluate(() => {
    const host = document.getElementById('rexapf-vietsub-overlay');
    const v = document.querySelector('#noteContainer video, video');
    return !!host && !!v && host.parentElement?.contains(v);
  });
  results[kind] = { id: info.id, st, spoken, msgs, overlay, sttCalls: stt.calls.slice(callsBefore) };
  console.log(' spoken', JSON.stringify(spoken.slice(0, 3)), 'overlay', overlay);
  await closeCard();
}
await page.goto('https://www.rednote.com/explore', { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 1500));
const after = await status();
await browser.close();
mock.close();

const S = results.sub, T = results.stt;
const ranges = media.filter((m) => m.range.includes(','));
console.log('stt calls', JSON.stringify(T?.sttCalls), 'multi-range reqs', ranges.length, 'hosts', [...new Set(media.map((m) => m.host))]);
const checks = {
  'XHS có phụ đề: đọc SRT, dịch, đọc': !!S && S.st.state === 'ready' && S.st.cues > 0 && S.spoken.length >= 1 && S.spoken.every((t) => t.startsWith('VI: ')) && /Xiaohongshu/.test(S.st.track?.name ?? ''),
  'XHS không phụ đề: nhận dạng giọng nói, dịch, đọc': !!T && T.st.state === 'ready' && T.spoken.length >= 1 && T.spoken.some((t) => t.startsWith('VI: 语音第')) && T.st.track?.kind === 'asr',
  'XHS STT: WAV 16 kHz, có tiếng (không phải im lặng), đoạn đầu ≤ 31 s': !!T && T.sttCalls.length >= 1 && T.sttCalls.every((c) => c.okWav && c.dur <= 120) && T.sttCalls[0].dur <= 31 && T.sttCalls[0].rms > 0.005,
  'XHS STT: báo tiến trình': !!T && T.msgs.some((m) => /nhận dạng giọng nói/i.test(m ?? '')),
  'phụ đề dịch nằm trong khung player XHS': !!S?.overlay,
  'đóng popup → dừng': after.state === 'idle' || !after.videoId,
};
let failed = 0;
for (const [k, v] of Object.entries(checks)) {
  console.log(v ? 'PASS' : 'FAIL', k);
  if (!v) failed++;
}
process.exit(failed ? 1 : 0);
