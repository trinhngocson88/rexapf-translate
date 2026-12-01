// E2E trên douyin.com THẬT (không đăng nhập): lấy video từ feed 精选, mở
//  (1) trang /video/<id>;  (2) popup ?modal_id=<id> trên feed;
//  (3) bấm thẻ video trên lưới 精选 (popup mở kiểu SPA).
// Mỗi video: đọc thông tin aweme (API/SSR), tải luồng audio DASH riêng qua Range, nhận dạng (mock), dịch, đọc.
// LLM và RexAPF STT là máy chủ giả lập :8899. Chạy: npm run build && node e2e/live-douyin.mjs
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
  if (/media-audio|mime_type=audio|\/video\/tos\//.test(u) && r.headers().range) media.push({ audio: /media-audio/.test(u), range: r.headers().range, url: u.slice(0, 60) });
});

const status = () =>
  sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: ['https://www.douyin.com/*'] });
    try {
      return await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' });
    } catch (e) {
      return { error: String(e) };
    }
  });

// Danh sách video từ feed 精选 (có luồng audio riêng, thời lượng 1–20 phút).
const feed = [];
page.on('response', async (r) => {
  if (!/\/aweme\/v\d\/web\/module\/feed/.test(r.url())) return;
  try {
    for (const a of JSON.parse(await r.text()).aweme_list ?? []) {
      const d = (a.video?.duration ?? 0) / 1000;
      if (a.aweme_type === 0 && a.video?.bit_rate_audio?.length && d > 40 && d < 1200) feed.push({ id: a.aweme_id, d });
    }
  } catch {}
});
await page.goto('https://www.douyin.com/jingxuan', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
for (let i = 0; i < 30 && (feed.length < 3 || !feed.some((f) => f.d < 150)); i++) await new Promise((r) => setTimeout(r, 1000));
console.log('feed videos', feed.length);

// Douyin đôi khi tự tải lại trang → thử lại khi ngữ cảnh bị hủy.
const ev = async (f, ...a) => {
  for (let k = 0; k < 5; k++) {
    try {
      return await page.evaluate(f, ...a);
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
};

const playing = () =>
  ev(() => {
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width > 200 && r.height > 100) { v.muted = false; v.volume = 1; if (v.paused) v.play().catch(() => {}); }
    }
  });

async function watch(label, expectId) {
  await sw.evaluate(() => (globalThis.__spoken = []));
  const callsBefore = stt.calls.length;
  let st, rewound = false;
  const msgs = [];
  for (let i = 0; i < 140; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (i % 4 === 0) await playing();
    st = await status();
    if (expectId && st.videoId !== expectId) {
      if (i % 6 === 0)
        console.log(' ', label, 'đợi', expectId, 'đang', st.videoId, st.state, await ev(() => location.search + ' ' + JSON.stringify([...document.querySelectorAll('video')].map((v) => { const r = v.getBoundingClientRect(); return [v.paused ? 'P' : 'play', r.width | 0, r.height | 0, v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid'), v.closest('[data-e2e]')?.getAttribute('data-e2e')]; }))));
      continue;
    }
    msgs.push(st.message);
    if (st.state === 'ready' && !rewound) {
      rewound = true;
      await ev(() => { for (const v of document.querySelectorAll('video')) if (!v.paused) v.currentTime = 0; });
    }
    if (i % 6 === 0) console.log(' ', label, JSON.stringify({ state: st.state, msg: st.message, vid: st.videoId, cues: st.cues, tr: st.translated, sp: st.spoken }));
    if (st.state === 'error' || st.state === 'nocaptions' || st.state === 'same-lang') break;
    if (st.spoken >= 2) break;
  }
  if (process.env.SHOT) await page.screenshot({ path: `/tmp/dy-${label}.png` }).catch(() => {});
  const spoken = (await sw.evaluate(() => globalThis.__spoken)).map((s) => s.text);
  const overlay = await ev(() => {
    const host = document.getElementById('rexapf-vietsub-overlay');
    return !!host && !!host.parentElement?.querySelector('video');
  });
  console.log(' ', label, 'calls', stt.calls.length - callsBefore, 'msgs', JSON.stringify([...new Set(msgs)]).slice(0, 300));
  console.log(' ', label, 'spoken', JSON.stringify(spoken.slice(0, 2)), 'overlay', overlay);
  return { st, spoken, msgs, overlay, sttCalls: stt.calls.slice(callsBefore) };
}

// A: video ngắn (nhận dạng xong trong lúc xem → được lưu); B: video khác bất kỳ.
const idA = (feed.find((f) => f.d < 150) ?? feed[0]).id;
const idB = feed.find((f) => f.id !== idA).id;
// (1) Trang chi tiết /video/<id>.
await page.goto(`https://www.douyin.com/video/${idA}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
const A = await watch('detail', idA);
// Mở lại cùng video: dùng bản nhận dạng đã lưu, không gọi máy chủ.
await page.goto(`https://www.douyin.com/video/${idA}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
const A2 = await watch('detail-again', idA);
// (2) Popup ?modal_id= trên feed.
await page.goto(`https://www.douyin.com/jingxuan?modal_id=${idB}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
const B = await watch('modal', idB);
// (3) Trên lưới 精选, bấm thẻ video → popup mở kiểu SPA (không tải lại trang).
await page.goto('https://www.douyin.com/jingxuan', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 8000));
let card = null;
for (let k = 0; k < 4; k++) {
  // Khách xem vài video → Douyin hiện hộp đăng nhập che lưới: đóng nó (nút ×) trước khi bấm thẻ.
  await page.keyboard.press('Escape');
  const x = await ev(() => {
    // Hộp đăng nhập: phần tử chứa chữ “Log in to Douyin” / “登录” → nút đóng là svg/nút nhỏ góc trên phải.
    const dlg = [...document.querySelectorAll('div')].find((d) => /Log in to Douyin|登录后/.test(d.innerText ?? '') && d.getBoundingClientRect().width > 400 && d.getBoundingClientRect().width < 900);
    if (!dlg) return null;
    const r = dlg.getBoundingClientRect();
    return { x: r.right - 40, y: r.top + 40 };
  });
  if (x) await page.mouse.click(x.x, x.y);
  await new Promise((r) => setTimeout(r, 1000));
  card = await ev((skip) => {
    const a = [...document.querySelectorAll('[data-aweme-id]')].filter((x) => {
      const r = x.getBoundingClientRect();
      return r.width > 100 && r.top > 400 && r.bottom < innerHeight + 200 && !skip.includes(x.getAttribute('data-aweme-id'));
    })[0];
    if (!a) return null;
    const r = a.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: a.getAttribute('data-aweme-id') };
  }, [idA, idB]);
  if (card) await page.mouse.click(card.x, card.y);
  await new Promise((r) => setTimeout(r, 3000));
  if (card && (await ev(() => location.search)).includes(card.id)) break;
}
console.log('card', JSON.stringify(card));
const C = await watch('next', card?.id ?? 'none');
await browser.close();
mock.close();

const audioReqs = media.filter((m) => m.audio);
console.log('stt calls', JSON.stringify(stt.calls.slice(0, 4)), 'audio range reqs', audioReqs.length, JSON.stringify(audioReqs.slice(0, 3)));
const ok = (R) => !!R && R.st.state === 'ready' && R.spoken.length >= 1 && R.spoken.some((t) => t.startsWith('VI: 语音第')) && R.st.track?.kind === 'asr';
const checks = {
  'trang /video/<id>: nhận dạng giọng nói, dịch, đọc': ok(A),
  'STT: WAV 16 kHz, có tiếng, đoạn đầu ≤ 31 s': !!A && A.sttCalls.length >= 1 && A.sttCalls.every((c) => c.okWav && c.dur <= 120) && A.sttCalls[0].dur <= 31 && A.sttCalls[0].rms > 0.005,
  'STT: báo tiến trình': !!A && A.msgs.some((m) => /nhận dạng giọng nói/i.test(m ?? '')),
  'chỉ tải luồng audio riêng (Range), không tải file video': audioReqs.length >= 2 && stt.calls.length >= 1,
  'mở lại: dùng bản đã lưu, không gọi máy chủ': ok(A2) && A2.sttCalls.length === 0,
  'popup ?modal_id= trên feed: thuyết minh': ok(B),
  'bấm thẻ trên lưới (SPA): thuyết minh video mới': ok(C) && C.st.videoId === card?.id,
  'phụ đề dịch nằm trong khung player': !!A?.overlay && !!B?.overlay,
};
let failed = 0;
for (const [k, v] of Object.entries(checks)) {
  console.log(v ? 'PASS' : 'FAIL', k);
  if (!v) failed++;
}
process.exit(failed ? 1 : 0);
