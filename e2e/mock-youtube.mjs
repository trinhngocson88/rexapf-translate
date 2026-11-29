// E2E: nạp extension thật, YouTube giả lập qua request interception.
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Chạy: npm run build && npm run e2e   (CHROME=/đường/dẫn/chrome để đổi trình duyệt)
const EXT = join(dirname(fileURLToPath(import.meta.url)), '../dist/extension');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// WAV im lặng 60s, 8kHz mono
const WAV = (() => {
  const n = 8000 * 60 * 2, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
})();
const REQUIRE_POT = process.env.POT !== '0';

// Phụ đề ASR giả: 10 câu, mỗi câu 3s
const events = [];
for (let i = 0; i < 10; i++) {
  events.push({ tStartMs: 1000 + i * 3000, dDurationMs: 2800, segs: [{ utf8: `This is sentence` }, { utf8: ` number ${i + 1}.`, tOffsetMs: 800 }] });
}
const captionJson = JSON.stringify({ events });

const html = (vid) => `<!doctype html><html><head><title>Mock - YouTube</title></head><body>
<div id="movie_player" style="position:relative;width:854px;height:480px;background:#000">
  <video class="html5-main-video" src="https://www.youtube.com/media.wav" style="width:100%;height:100%" muted></video>
  <button class="ytp-subtitles-button" aria-pressed="false">CC</button>
</div>
<script>
  const VID='${vid}';
  const resp = { videoDetails: { videoId: VID, title: 'Mock talk' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    { baseUrl: 'https://www.youtube.com/api/timedtext?v='+VID+'&caps=asr&signature=x', languageCode: 'en', kind: 'asr', name: { simpleText: 'English (auto-generated)' }, vssId: 'a.en', isTranslatable: true } ] } } };
  const p = document.getElementById('movie_player');
  p.getPlayerResponse = () => resp;
  p.getVideoData = () => ({ video_id: VID });
  const btn = document.querySelector('.ytp-subtitles-button');
  btn.addEventListener('click', () => {
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on));
    if (on) fetch('/api/timedtext?v='+VID+'&caps=asr&signature=x&lang=en&kind=asr&pot=GOODTOKEN&fmt=json3').then(r=>r.text()).then(t=>console.log('player got captions', t.length));
  });
  const v = document.querySelector('video'); v.play().catch(e=>console.log('play err', e.message));
</script></body></html>`;

let llmCalls = 0;
const mock = http.createServer(async (req, res) => {
  console.log('[llm]', req.method, req.url);
  res.setHeader('access-control-allow-origin','*'); res.setHeader('access-control-allow-headers','*');
  if (req.method !== 'POST') return res.end();
  let body = '';
  for await (const c of req) body += c;
  const j = JSON.parse(body);
  const lines = JSON.parse(j.messages[1].content.split('lines:\n')[1]);
  llmCalls++;
  const t = lines.map((l) => l.text.replace('This is sentence number', 'Đây là câu số'));
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ t }) } }] }));
});
await new Promise((r) => mock.listen(8899, r));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  pipe: true,
  enableExtensions: [EXT],
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'))).worker();
await sw.evaluate(async () => {
  const cur = (await chrome.storage.sync.get('settings')).settings ?? {};
  await chrome.storage.sync.set({ settings: { ...cur, llmBaseUrl: 'http://localhost:8899/v1', llmModel: 'mock', mode: 'direct', targetLang: 'vi', duckVolume: 0.2 } });
  // Ghi lại các lần gọi TTS để kiểm tra (vẫn gọi tts thật).
  globalThis.__spoken = [];
  const orig = chrome.tts.speak.bind(chrome.tts);
  chrome.tts.speak = (text, opts, cb) => {
    globalThis.__spoken.push({ text, rate: opts.rate, lang: opts.lang, at: Date.now() });
    // Engine TTS headless có thể không có giọng → giả lập kết thúc sau thời lượng ước tính.
    setTimeout(() => opts.onEvent?.({ type: 'end' }), Math.min(2500, text.length * 60));
    cb?.();
  };
});
for (const p of await browser.pages()) if (p.url().startsWith('chrome-extension://')) await p.close();

const page = await browser.newPage();
const timedtextHits = [];
await page.setRequestInterception(true);
page.on('request', (r) => {
  const u = new URL(r.url());
  if (u.hostname !== 'www.youtube.com') return r.continue();
  if (u.pathname === '/watch') return r.respond({ status: 200, contentType: 'text/html', body: html(u.searchParams.get('v')) });
  if (u.pathname === '/media.wav') {
    const range = r.headers().range;
    const m = range && range.match(/bytes=(\d+)-(\d*)/);
    if (m) {
      const a = +m[1], b = m[2] ? +m[2] : WAV.length - 1;
      return r.respond({ status: 206, headers: { 'content-range': `bytes ${a}-${b}/${WAV.length}`, 'accept-ranges': 'bytes', 'content-type': 'audio/wav' }, body: WAV.subarray(a, b + 1) });
    }
    return r.respond({ status: 200, headers: { 'accept-ranges': 'bytes' }, contentType: 'audio/wav', body: WAV });
  }
  if (u.pathname === '/api/timedtext') {
    const ok = !REQUIRE_POT || u.searchParams.get('pot') === 'GOODTOKEN';
    timedtextHits.push({ pot: u.searchParams.get('pot'), fmt: u.searchParams.get('fmt'), ok });
    return r.respond({ status: 200, contentType: 'application/json', body: ok ? captionJson : '' });
  }
  return r.respond({ status: 404, body: '' });
});
page.on('console', (m) => console.log('[page]', m.text().slice(0, 160)));
await page.goto('https://www.youtube.com/watch?v=MOCKVID0001', { waitUntil: 'domcontentloaded' });

const status = () =>
  sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
    try {
      return await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' });
    } catch (e) {
      return { err: String(e) };
    }
  });

const volumes = [];
let st;
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 500));
  st = await status();
  const v = await page.evaluate(() => {
    const v = document.querySelector('video');
    return { t: +v.currentTime.toFixed(2), vol: +v.volume.toFixed(2), sub: document.getElementById('rexapf-vietsub-overlay')?.shadowRoot?.querySelector('.sub.on')?.textContent ?? '' };
  });
  volumes.push(v.vol);
  if (i % 4 === 0) console.log(JSON.stringify({ state: st.state, msg: st.message, tr: st.translated, sp: st.spoken, ...v }));
  if (st.spoken >= 4) break;
}

// Thử tua: seek tới 20s → các câu trước bị bỏ, đọc tiếp câu ở 22s
await page.evaluate(() => (document.querySelector('video').currentTime = 21.5));
for (let k=0;k<6;k++){ await new Promise((r) => setTimeout(r, 500)); console.log('after seek', JSON.stringify(await page.evaluate(() => ({ t: document.querySelector('video').currentTime, seekable: document.querySelector('video').seekable.length ? document.querySelector('video').seekable.end(0) : 0, sub: document.getElementById('rexapf-vietsub-overlay')?.shadowRoot?.querySelector('.sub.on')?.textContent ?? '' })))); }
const spoken = await sw.evaluate(() => globalThis.__spoken);
const ccAfter = await page.evaluate(() => document.querySelector('.ytp-subtitles-button').getAttribute('aria-pressed'));
console.log('timedtext hits:', JSON.stringify(timedtextHits));
console.log('spoken:', JSON.stringify(spoken.map((s) => [s.text, s.rate, s.lang])));
console.log('LLM calls:', llmCalls, '| min volume:', Math.min(...volumes), '| max volume:', Math.max(...volumes), '| CC restored off:', ccAfter === 'false');
const texts = spoken.map((s) => s.text);
const checks = {
  'lấy được phụ đề qua URL có PoToken của player': timedtextHits.some((h) => h.pot === 'GOODTOKEN' && h.ok),
  'dịch theo lô (1 lần gọi LLM cho 10 câu)': llmCalls === 1,
  'đọc tuần tự câu 1–4 bằng vi-VN': ['1', '2', '3', '4'].every((n, i) => texts[i] === `Đây là câu số ${n}.`) && spoken.every((s) => s.lang === 'vi-VN'),
  'sau khi tua tới 21.5s đọc câu 8, bỏ câu 5–7': texts[4] === 'Đây là câu số 8.' && !texts.some((t) => /số [567]\./.test(t)),
  'giảm tiếng gốc khi đọc (20%) và khôi phục (100%)': Math.min(...volumes) === 0.2 && Math.max(...volumes) === 1,
  'trả lại trạng thái CC của người dùng': ccAfter === 'false',
};
let failed = 0;
for (const [k, v] of Object.entries(checks)) { console.log(v ? 'PASS' : 'FAIL', k); if (!v) failed++; }
process.exitCode = failed ? 1 : 0;
await browser.close();
mock.close();
