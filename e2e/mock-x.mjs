// E2E: nạp extension thật trên trang X giả lập (x.com + video.twimg.com qua request interception).
// Chạy: npm run build && npm run e2e:x
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const EXT = join(dirname(fileURLToPath(import.meta.url)), '../dist/extension');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const wav = (seconds) => {
  const n = Math.round(8000 * seconds) * 2, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
};
const WAV = wav(60);
const MAIN = '2127075334042382336'; // video đang xem, có tiếng, có phụ đề tự động
const MUTED = '2125641730489782272'; // video tự phát tắt tiếng phía trên — không được chọn
const NOSUB = '2127067062816141312'; // video không có phụ đề

const pad = (n) => String(n).padStart(2, '0');
const ts = (s) => `00:00:${pad(Math.floor(s))}.${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`;
// 10 câu, mỗi câu 3s, chia làm 2 segment VTT; cue đầu segment 2 lặp lại cue cuối segment 1.
const cue = (i) => `${ts(1 + i * 3)} --> ${ts(3.8 + i * 3)}\n<X-word-ms ms=200,300 index=${i + 1}>This is sentence number ${i + 1}.</X-word-ms>`;
const vtt1 = `WEBVTT\n\n${[0, 1, 2, 3, 4].map(cue).join('\n\n')}\n`;
const vtt2 = `WEBVTT\n\n${[4, 5, 6, 7, 8, 9].map(cue).join('\n\n')}\n`;
const master = (id, subs) => `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
${subs ? `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="en (auto-generated)",DEFAULT=NO,FORCED=NO,URI="/amplify_video/${id}/pl/s0/subs.m3u8",LANGUAGE="en",AUTOSELECT=YES,CHARACTERISTICS="twitter.show-text-when-muted,twitter.auto-generated"\n` : ''}#EXT-X-MEDIA:NAME="Audio",TYPE=AUDIO,GROUP-ID="audio-32000",AUTOSELECT=YES,URI="/amplify_video/${id}/pl/mp4a/32000/a.m3u8"

#EXT-X-STREAM-INF:BANDWIDTH=256359,RESOLUTION=320x568,CODECS="mp4a.40.2,avc1.4D401E"${subs ? ',SUBTITLES="subs"' : ''},AUDIO="audio-32000"
/amplify_video/${id}/pl/avc1/320x568/v.m3u8
`;
const subsPl = (id) => `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:20\n#EXTINF:15.0,\n/subtitles/amplify_video/${id}/0/a.vtt\n#EXTINF:20.0,\n/subtitles/amplify_video/${id}/0/b.vtt\n#EXT-X-ENDLIST\n`;

const tweet = (id, { muted, autoplay }) => `<article><div data-testid="tweetText">Tweet ${id}</div>
<div data-testid="videoComponent" style="position:relative;width:560px;height:315px;background:#000">
  <video poster="https://pbs.twimg.com/amplify_video_thumb/${id}/img/p.jpg" src="https://x.com/media.wav?${id}" ${muted ? 'muted' : ''} ${autoplay ? 'data-autoplay' : ''} style="width:100%;height:100%"></video>
</div></article>`;
const html = () => `<!doctype html><html><head><title>Home / X</title></head><body style="margin:0">
${tweet(MUTED, { muted: true, autoplay: true })}
${tweet(MAIN, { muted: false })}
${tweet(NOSUB, { muted: false })}
<script>
  // Player X: tải master playlist của video khi bắt đầu phát.
  for (const v of document.querySelectorAll('video')) {
    const id = v.poster.match(/thumb\\/(\\d+)/)[1];
    v.addEventListener('play', () => fetch('https://video.twimg.com/amplify_video/' + id + '/pl/master.m3u8?tag=16').then((r) => r.text()), { once: true });
    if (v.dataset.autoplay) v.play();
  }
  window.playMain = () => { const v = document.querySelectorAll('video')[1]; v.scrollIntoView({ block: 'center' }); return v.play(); };
  window.playNoSub = () => { const vs = document.querySelectorAll('video'); vs[1].pause(); vs[2].scrollIntoView({ block: 'center' }); return vs[2].play(); };
</script></body></html>`;

let llmCalls = 0;
const mock = http.createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', '*');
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
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=900,1400'],
});
const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'))).worker();
await sw.evaluate(async () => {
  const cur = (await chrome.storage.sync.get('settings')).settings ?? {};
  await chrome.storage.sync.set({ settings: { ...cur, llmBaseUrl: 'http://localhost:8899/v1', llmModel: 'mock', mode: 'direct', targetLang: 'vi', duckVolume: 0.2 } });
  globalThis.__spoken = [];
  chrome.tts.speak = (text, opts, cb) => {
    globalThis.__spoken.push({ text, lang: opts.lang });
    setTimeout(() => opts.onEvent?.({ type: 'end' }), Math.min(2500, text.length * 60));
    cb?.();
  };
}, );
for (const p of await browser.pages()) if (p.url().startsWith('chrome-extension://')) await p.close();

const page = await browser.newPage();
await page.setViewport({ width: 900, height: 1400 });
const cdn = [];
await page.setRequestInterception(true);
page.on('request', (r) => {
  const u = new URL(r.url());
  const cors = { 'access-control-allow-origin': 'https://x.com' };
  if (u.hostname === 'x.com') {
    if (u.pathname === '/home') return r.respond({ status: 200, contentType: 'text/html', body: html() });
    if (u.pathname === '/media.wav') {
      const m = r.headers().range?.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        const a = +m[1], b = m[2] ? +m[2] : WAV.length - 1;
        return r.respond({ status: 206, headers: { 'content-range': `bytes ${a}-${b}/${WAV.length}`, 'accept-ranges': 'bytes', 'content-type': 'audio/wav' }, body: WAV.subarray(a, b + 1) });
      }
      return r.respond({ status: 200, headers: { 'accept-ranges': 'bytes' }, contentType: 'audio/wav', body: WAV });
    }
  }
  if (u.hostname === 'pbs.twimg.com') return r.respond({ status: 404, body: '' });
  if (u.hostname === 'video.twimg.com') {
    cdn.push(u.pathname);
    const id = u.pathname.match(/\/(\d{6,})\//)?.[1];
    if (u.pathname.endsWith('/pl/master.m3u8')) return r.respond({ status: 200, headers: cors, contentType: 'application/x-mpegURL', body: master(id, id !== NOSUB) });
    if (u.pathname.endsWith('/pl/s0/subs.m3u8')) return r.respond({ status: 200, headers: cors, contentType: 'application/x-mpegURL', body: subsPl(id) });
    if (u.pathname.endsWith('/0/a.vtt')) return r.respond({ status: 200, headers: cors, contentType: 'text/vtt', body: vtt1 });
    if (u.pathname.endsWith('/0/b.vtt')) return r.respond({ status: 200, headers: cors, contentType: 'text/vtt', body: vtt2 });
  }
  return r.respond({ status: 404, body: '' });
});
page.on('console', (m) => console.log('[page]', m.text().slice(0, 160)));
await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded' });

const status = () =>
  sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://x.com/*' });
    try {
      return await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' });
    } catch (e) {
      return { err: String(e) };
    }
  });

// Chỉ có video tắt tiếng đang tự phát → chưa thuyết minh.
await new Promise((r) => setTimeout(r, 2500));
const idleSt = await status();
console.log('idle', JSON.stringify(idleSt));

await page.evaluate(() => window.playMain());
const vols = [];
let st;
let overlayIn = false;
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 500));
  st = await status();
  const v = await page.evaluate(() => {
    const v = document.querySelectorAll('video')[1];
    const host = document.getElementById('rexapf-vietsub-overlay');
    return { t: +v.currentTime.toFixed(2), vol: +v.volume.toFixed(2), inPlayer: !!host && v.parentElement.contains(host), sub: host?.shadowRoot?.querySelector('.sub.on')?.textContent ?? '' };
  });
  vols.push(v.vol);
  overlayIn ||= v.inPlayer;
  if (i % 4 === 0) console.log(JSON.stringify({ state: st.state, msg: st.message, vid: st.videoId, tr: st.translated, cues: st.cues, sp: st.spoken, ...v }));
  if (st.spoken >= 4) break;
}
const mainSt = st;
const spoken = await sw.evaluate(() => globalThis.__spoken);
const texts = spoken.map((s) => s.text);
console.log('spoken', JSON.stringify(texts));

// Chuyển sang video không có phụ đề.
await page.evaluate(() => window.playNoSub());
let noSubSt;
for (let i = 0; i < 16; i++) {
  await new Promise((r) => setTimeout(r, 500));
  noSubSt = await status();
  if (noSubSt.videoId === NOSUB && noSubSt.state !== 'loading') break;
}
console.log('nosub', JSON.stringify(noSubSt));

await browser.close();
mock.close();

const checks = {
  'không thuyết minh video tự phát đang tắt tiếng': idleSt.state === 'idle' && !cdn.some((p) => p.includes(`/${MUTED}/pl/s0`)),
  'nhận video đang xem có tiếng (đúng mã media)': mainSt.videoId === MAIN,
  'đọc phụ đề tự động từ HLS (10 câu, bỏ cue trùng giữa 2 segment)': mainSt.cues === 10 && cdn.filter((p) => p.endsWith('.vtt')).length >= 2,
  'dịch theo lô (1 lần gọi LLM)': llmCalls === 1,
  'đọc tuần tự câu 1–4 bằng vi-VN': ['1', '2', '3', '4'].every((n, i) => texts[i] === `Đây là câu số ${n}.`) && spoken.every((s) => s.lang === 'vi-VN'),
  'giảm tiếng gốc khi đọc (20%) và khôi phục (100%)': Math.min(...vols) === 0.2 && Math.max(...vols) === 1,
  'phụ đề dịch nằm trong khung video X': overlayIn,
  'video không có phụ đề → báo rõ': noSubSt.videoId === NOSUB && noSubSt.state === 'nocaptions',
};
let failed = 0;
for (const [k, v] of Object.entries(checks)) {
  console.log(v ? 'PASS' : 'FAIL', k);
  if (!v) failed++;
}
process.exitCode = failed ? 1 : 0;
