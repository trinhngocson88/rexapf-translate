import { getLanguage } from '../../shared/languages.ts';
import { getSecrets, getSettings, saveSecrets, saveSettings } from '../../shared/storage.ts';
import type { Settings, TtsProvider, VieneuVoice } from '../../shared/types.ts';
import { VIENEU_ORIGIN } from '../../shared/vieneu.ts';
import { ICON, esc, hydrateIcons } from '../ui/icons.ts';
import { VOICE_CHIPS, chromeVoiceItems, sourceLanguageItems, vieneuItems, vieneuSub, voiceAvatar } from '../ui/items.ts';
import { Segmented, Select, bindSlider } from '../ui/select.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);

type Tone = 'ok' | 'err' | 'hint';
function say(id: string, tone: Tone, text: string, icon = false) {
  const el = $(id);
  el.className = `${el.classList.contains('msg') ? 'msg ' : 'inline-msg '}${tone}`;
  el.innerHTML = icon && tone === 'ok' ? ICON.check : '';
  el.append(text);
}

// ---------- Điều hướng sidebar ----------
const VIEWS = ['translate', 'voice', 'account', 'advanced', 'about'];
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'translate';
  for (const id of VIEWS) $(`v-${id}`).classList.toggle('on', id === v);
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.nav')) {
    if (a.hash === `#${v}`) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  $('vnPreview').hidden = v !== 'voice';
}

// ---------- Quyền truy cập ----------
async function requestOrigins(origins: string[]): Promise<boolean> {
  try {
    // Gọi ngay trong user-gesture; nếu đã cấp thì Chrome trả true luôn.
    return await chrome.permissions.request({ origins });
  } catch {
    return chrome.permissions.contains({ origins }).catch(() => false);
  }
}
function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}

// ---------- Trạng thái ----------
let mode: Segmented;
let provider: Segmented;
let sourceSel: Select;
let chromeSel: Select;
let vieneuVoice = 'Ban Mai';
let voices: VieneuVoice[] = [];
let chip = 'all';
let playing = '';
let dirty = false;

function markDirty() {
  if (dirty) return;
  dirty = true;
  say('result', 'hint', 'Có thay đổi chưa lưu');
}

function syncBody() {
  document.querySelectorAll<HTMLElement>('[data-mode]').forEach((el) => (el.hidden = el.dataset.mode !== mode.value));
  document.querySelectorAll<HTMLElement>('[data-tts]').forEach((el) => (el.hidden = el.dataset.tts !== provider.value));
}

// ---------- Lưới giọng VieNeu ----------
const GRID_LIMIT = 60;
function renderGrid() {
  const grid = $('voiceGrid');
  const q = norm(input('vnSearch').value.trim());
  const c = VOICE_CHIPS.find((x) => x.id === chip) ?? VOICE_CHIPS[0]!;
  const all = vieneuItems(voices, vieneuVoice).filter(
    (i) => i.value === vieneuVoice || (c.test(i) && (!q || norm(`${i.label} ${i.sub ?? ''} ${i.keywords ?? ''}`).includes(q))),
  );
  // Giọng đang chọn luôn đứng đầu để dễ thấy.
  all.sort((a, b) => Number(b.value === vieneuVoice) - Number(a.value === vieneuVoice));
  const shown = all.slice(0, GRID_LIMIT);
  grid.innerHTML =
    shown
      .map((i) => {
        const v = voices.find((x) => x.id === i.value);
        const sub = v ? vieneuSub(v) : i.sub ?? '';
        const on = i.value === vieneuVoice;
        return `<div class="vcard" role="radio" tabindex="${on ? 0 : -1}" aria-checked="${on}" data-v="${esc(i.value)}" title="${esc(`${i.label} — ${sub}`)}">${voiceAvatar(
          i.label,
          v?.gender,
        )}<span class="t"><b>${esc(i.label)}</b><small>${esc(sub)}</small></span><button type="button" class="play${playing === i.value ? ' busy' : ''}" data-play="${esc(
          i.value,
        )}" aria-label="Nghe thử ${esc(i.label)}">${ICON.play}</button></div>`;
      })
      .join('') +
    (all.length > GRID_LIMIT ? `<div class="vg-more hint">Còn ${all.length - GRID_LIMIT} giọng — gõ tên để tìm nhanh hơn</div>` : '') +
    (!all.length ? `<div class="vg-more hint">${voices.length ? 'Không tìm thấy giọng phù hợp' : 'Chưa tải được danh sách giọng'}</div>` : '');
  $('vnCount').textContent = voices.length ? `· ${voices.length} giọng` : '';
}

function renderChips() {
  $('vnChips').innerHTML = VOICE_CHIPS.map(
    (c) => `<button type="button" class="chip" data-chip="${c.id}" aria-pressed="${c.id === chip}">${esc(c.label)}</button>`,
  ).join('');
}

async function loadVoices(refresh = false) {
  const allowed = await chrome.permissions.contains({ origins: [VIENEU_ORIGIN] });
  if (!allowed) {
    // Chưa có quyền: vẫn hiện danh sách đã lưu (nếu có).
    const c = await chrome.storage.local.get('vieneuVoices');
    voices = (c.vieneuVoices as { voices?: VieneuVoice[] } | undefined)?.voices ?? [];
    renderGrid();
    say('vnInfo', 'hint', 'Bấm “Lưu thay đổi” để cấp quyền truy cập api.vieneu.io' + (voices.length ? '.' : ' và tải danh sách 700+ giọng.'));
    return;
  }
  const r: any = await chrome.runtime.sendMessage({ type: 'vieneu.voices', refresh });
  voices = r?.voices ?? [];
  renderGrid();
  if (!r?.ok) say('vnInfo', 'err', `Không tải được danh sách giọng: ${r?.error ?? 'lỗi'}`);
}

async function preview(voice: string) {
  if (playing) return;
  if (!(await requestOrigins([VIENEU_ORIGIN]))) return say('vnInfo', 'err', 'Cần cấp quyền truy cập api.vieneu.io');
  await saveSecrets({ vieneuApiKey: input('vieneuApiKey').value.trim() });
  playing = voice;
  renderGrid();
  say('vnInfo', 'hint', `Đang tạo giọng ${voice}…`);
  const st = await getSettings();
  const t0 = Date.now();
  const r: any = await chrome.runtime
    .sendMessage({ type: 'vieneu.preview', voice, text: `Xin chào, tôi là ${voice}. Đây là giọng thuyết minh của RexAPF Translate.`, rate: st.rate, volume: st.ttsVolume })
    .catch((e) => ({ ok: false, error: String(e) }));
  playing = '';
  renderGrid();
  if (r?.error && !r.event) {
    setKeyState(false, r.error);
    return say('vnInfo', 'err', r.error);
  }
  if (r?.ok) setKeyState(true);
  say(
    'vnInfo',
    r?.ok ? 'ok' : 'err',
    r?.ok
      ? `${voice}: ${r.cached ? 'lấy từ bộ nhớ đệm' : `tạo trong ${Math.max(0, (Date.now() - t0 - (r.ms ?? 0)) / 1000).toFixed(1)}s`}, dài ${Number(r.duration ?? 0).toFixed(1)}s`
      : `Lỗi phát: ${r?.error ?? r?.event}`,
  );
}

function setKeyState(ok: boolean | null, why = '') {
  const el = $('vnState');
  if (ok === null) {
    el.innerHTML = '';
    return;
  }
  el.className = `state ${ok ? 'ok' : 'err'}`;
  el.innerHTML = ok ? `${ICON.check}Đã kết nối` : '';
  if (!ok) el.textContent = 'Lỗi key';
  el.title = why;
}

async function balance(silent = false) {
  if (!input('vieneuApiKey').value.trim()) {
    setKeyState(null);
    return;
  }
  if (!silent && !(await requestOrigins([VIENEU_ORIGIN]))) return say('vnInfo', 'err', 'Cần cấp quyền truy cập api.vieneu.io');
  if (silent && !(await chrome.permissions.contains({ origins: [VIENEU_ORIGIN] }))) return;
  if (!silent) await saveSecrets({ vieneuApiKey: input('vieneuApiKey').value.trim() });
  const r: any = await chrome.runtime.sendMessage({ type: 'vieneu.account' }).catch(() => null);
  if (!r?.ok) {
    setKeyState(false, r?.error ?? '');
    ['stTokens', 'stHours', 'stPlan'].forEach((id) => ($(id).textContent = '—'));
    if (!silent) say('vnInfo', 'err', r?.error ?? 'Lỗi');
    return;
  }
  setKeyState(true);
  const tokens = Number(r.spendable ?? 0);
  const chars = Math.floor(tokens / 2.21);
  $('stTokens').textContent = tokens.toLocaleString('vi-VN');
  $('stHours').innerHTML = `≈ ${(chars / 40000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} giờ <em>video thoại</em>`;
  const plan = typeof r.plan === 'string' ? r.plan : (r.plan?.name ?? r.plan?.id ?? '');
  $('stPlan').textContent = plan || '—';
  if (!silent) say('vnInfo', 'ok', 'Đã cập nhật số dư');
}

// ---------- Lưu ----------
async function save(): Promise<boolean> {
  const patch: Partial<Settings> = {
    mode: mode.value as Settings['mode'],
    llmBaseUrl: input('llmBaseUrl').value.trim(),
    llmModel: input('llmModel').value.trim(),
    serverUrl: input('serverUrl').value.trim(),
    sourceLang: sourceSel.value || 'auto',
    maxRate: Number(input('maxRate').value),
    pitch: Number(input('pitch').value),
    ttsProvider: provider.value as TtsProvider,
    vieneuVoice: vieneuVoice || 'Ban Mai',
    voiceName: chromeSel.value,
  };
  const url = patch.mode === 'direct' ? patch.llmBaseUrl! : patch.serverUrl!;
  const vn = patch.ttsProvider === 'vieneu';
  const origins = [originOf(url), vn ? VIENEU_ORIGIN : null].filter((x): x is string => !!x);
  // permissions.request phải chạy ngay trong user-gesture: gộp mọi origin vào một lần xin quyền.
  const granted = origins.length ? await requestOrigins(origins) : true;
  await saveSettings(patch);
  await saveSecrets({
    llmApiKey: input('llmApiKey').value.trim(),
    licenseKey: input('licenseKey').value.trim(),
    vieneuApiKey: input('vieneuApiKey').value.trim(),
  });
  dirty = false;
  if (vn && granted) {
    if (!voices.length) void loadVoices();
    void balance(true);
  }
  if (!granted) {
    say('result', 'err', 'Đã lưu, nhưng chưa được cấp quyền truy cập máy chủ.');
    return false;
  }
  say('result', 'ok', 'Đã lưu', true);
  return true;
}

// ---------- Khởi tạo ----------
async function main() {
  hydrateIcons();
  const ver = `Phiên bản ${chrome.runtime.getManifest().version}`;
  $('ver').textContent = ver;
  $('ver2').textContent = ver;
  window.addEventListener('hashchange', route);
  route();

  const [s, sec] = await Promise.all([getSettings(), getSecrets()]);
  vieneuVoice = s.vieneuVoice;

  mode = new Segmented($('mode'), () => {
    syncBody();
    markDirty();
  });
  mode.set(s.mode);
  provider = new Segmented($('ttsProvider'), (v) => {
    syncBody();
    markDirty();
    if (v === 'vieneu' && !voices.length) void loadVoices();
  });
  provider.set(s.ttsProvider);
  syncBody();

  input('llmBaseUrl').value = s.llmBaseUrl;
  input('llmModel').value = s.llmModel;
  input('llmApiKey').value = sec.llmApiKey;
  input('serverUrl').value = s.serverUrl;
  input('licenseKey').value = sec.licenseKey;
  input('vieneuApiKey').value = sec.vieneuApiKey;
  for (const id of ['llmBaseUrl', 'llmModel', 'llmApiKey', 'serverUrl', 'licenseKey']) input(id).addEventListener('input', markDirty);
  input('vieneuApiKey').addEventListener('input', () => {
    setKeyState(null);
    markDirty();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-reveal]')) {
    b.addEventListener('click', () => {
      const el = input(b.dataset.reveal!);
      el.type = el.type === 'password' ? 'text' : 'password';
      b.textContent = el.type === 'password' ? 'Hiện' : 'Ẩn';
    });
  }

  sourceSel = new Select($('sourceLang'), { searchable: true, searchPlaceholder: 'Tìm ngôn ngữ…', onChange: markDirty });
  sourceSel.setItems(sourceLanguageItems(), s.sourceLang);

  const lang = getLanguage(s.targetLang);
  $('chromeLang').textContent = `${lang.flag} ${lang.name}`;
  chromeSel = new Select($('voiceName'), { tall: true, searchable: true, searchPlaceholder: 'Tìm giọng…', onChange: markDirty });
  chromeSel.setItems(await chromeVoiceItems(s.targetLang), s.voiceName);

  input('maxRate').value = String(s.maxRate);
  input('pitch').value = String(s.pitch);
  bindSlider(input('maxRate'), $('maxRateVal'), (v) => `${v.toFixed(1)}×`);
  bindSlider(input('pitch'), $('pitchVal'), (v) => v.toFixed(2));
  input('maxRate').addEventListener('input', markDirty);
  input('pitch').addEventListener('input', markDirty);

  // Lưới giọng VieNeu
  renderChips();
  $('vnChips').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-chip]');
    if (!b) return;
    chip = b.dataset.chip!;
    renderChips();
    renderGrid();
  });
  input('vnSearch').addEventListener('input', renderGrid);
  const grid = $('voiceGrid');
  grid.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const p = t.closest<HTMLElement>('[data-play]');
    if (p) return void preview(p.dataset.play!);
    const card = t.closest<HTMLElement>('.vcard');
    if (!card) return;
    vieneuVoice = card.dataset.v!;
    renderGrid();
    markDirty();
  });
  grid.addEventListener('keydown', (e) => {
    const cards = [...grid.querySelectorAll<HTMLElement>('.vcard')];
    const i = cards.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (d) {
      e.preventDefault();
      cards[Math.max(0, Math.min(cards.length - 1, i + d))]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      vieneuVoice = cards[i]!.dataset.v!;
      renderGrid();
      markDirty();
      grid.querySelector<HTMLElement>('.vcard[aria-checked=true]')?.focus();
    }
  });
  renderGrid();
  void loadVoices();
  void balance(true);

  $('vnRefresh').addEventListener('click', async () => {
    await requestOrigins([VIENEU_ORIGIN]);
    await saveSecrets({ vieneuApiKey: input('vieneuApiKey').value.trim() });
    await loadVoices(true);
    say('vnInfo', 'ok', `Đã tải ${voices.length} giọng`);
  });
  $('vnBalance').addEventListener('click', () => void balance());
  $('vnPreview').addEventListener('click', async () => {
    if (provider.value === 'vieneu') return preview(vieneuVoice);
    await testChromeVoice();
  });
  $('testVoice').addEventListener('click', () => void testChromeVoice());

  $('save').addEventListener('click', () => void save());
  $('test').addEventListener('click', async () => {
    if (!(await save())) return;
    say('testMsg', 'hint', 'Đang kiểm tra…');
    const res: any = await chrome.runtime.sendMessage({ type: 'testConnection' });
    say('testMsg', res?.ok ? 'ok' : 'err', res?.message ?? 'Lỗi không xác định');
  });
  $('checkAcct').addEventListener('click', async () => {
    await save();
    const res: any = await chrome.runtime.sendMessage({ type: 'account' });
    if (!res?.ok) return say('acct', 'err', res?.error ?? 'Lỗi');
    say('acct', 'ok', `${res.name ?? ''} · Gói ${res.usage.plan}: đã dùng ${res.usage.used.toLocaleString()}/${res.usage.limit.toLocaleString()} ký tự tháng này`);
  });
  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'vieneu.clearCache' }).catch(() => null);
    say('cacheMsg', 'ok', 'Đã xóa bộ nhớ đệm giọng');
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
}

async function testChromeVoice() {
  const st = await getSettings();
  const lang = getLanguage(st.targetLang);
  const voices = (await chrome.tts.getVoices()).filter((v) => v.lang?.toLowerCase().startsWith(lang.code));
  say(
    'voiceInfo',
    voices.length ? 'hint' : 'err',
    voices.length
      ? `${voices.length} giọng ${lang.name} khả dụng`
      : `Máy chưa có giọng ${lang.name}. macOS: Cài đặt → Trợ năng → Nội dung được đọc → Giọng hệ thống. Windows: Settings → Time & language → Speech.`,
  );
  const sample: Record<string, string> = { vi: 'Xin chào, đây là giọng thuyết minh thử nghiệm của RexAPF Translate.', en: 'Hello, this is a sample dubbing voice.' };
  await chrome.runtime.sendMessage({
    type: 'tts.speak',
    text: sample[lang.code] ?? sample.en,
    lang: lang.tts,
    voiceName: chromeSel.value,
    rate: st.rate,
    pitch: Number(input('pitch').value),
    volume: st.ttsVolume,
  });
}

function norm(s: string) {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
}

void main();
