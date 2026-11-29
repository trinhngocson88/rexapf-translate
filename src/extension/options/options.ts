import { getLanguage, LANGUAGES } from '../../shared/languages.ts';
import { getSecrets, getSettings, saveSecrets, saveSettings } from '../../shared/storage.ts';
import type { Settings, TtsProvider, VieneuVoice } from '../../shared/types.ts';
import { groupVoices, VIENEU_ORIGIN, voiceLabel } from '../../shared/vieneu.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);

function setMode(mode: Settings['mode']) {
  document.body.classList.remove('direct', 'server');
  document.body.classList.add(mode);
}

function setTts(p: TtsProvider) {
  document.body.classList.remove('tts-chrome', 'tts-vieneu');
  document.body.classList.add(`tts-${p}`);
}
const ttsProvider = () => (document.querySelector<HTMLInputElement>('input[name=ttsProvider]:checked')?.value ?? 'chrome') as TtsProvider;

let allVoices: VieneuVoice[] = [];
function renderVoices(current: string) {
  const sel = $<HTMLSelectElement>('vieneuVoice');
  const region = $<HTMLSelectElement>('vnRegion').value;
  const gender = $<HTMLSelectElement>('vnGender').value;
  const list = allVoices.filter(
    (v) => v.id === current || v.kind === 'cloned' || ((!region || v.region === region) && (!gender || v.gender === gender)),
  );
  sel.innerHTML = '';
  for (const g of groupVoices(list)) {
    const og = document.createElement('optgroup');
    og.label = g.label;
    for (const v of g.voices) og.append(new Option(voiceLabel(v), v.id));
    sel.append(og);
  }
  if (!list.some((v) => v.id === current)) sel.prepend(new Option(current, current));
  sel.value = current;
  $('vnCount').textContent = allVoices.length ? `(${list.length}/${allVoices.length} giọng)` : '';
}
async function loadVoices(current: string, refresh = false) {
  if (!(await chrome.permissions.contains({ origins: [VIENEU_ORIGIN] }))) {
    renderVoices(current);
    return info('hint', 'Bấm "Lưu" (hoặc ↻) để cấp quyền truy cập api.vieneu.io và tải danh sách 700+ giọng.');
  }
  const r: any = await chrome.runtime.sendMessage({ type: 'vieneu.voices', refresh });
  allVoices = r?.voices ?? [];
  renderVoices(current);
  if (!r?.ok) info('err', `Không tải được danh sách giọng: ${r?.error ?? 'lỗi'}`);
}
function info(cls: string, text: string) {
  const el = $('vnInfo');
  el.className = cls;
  el.textContent = text;
}

async function ensureVieneuPermission(): Promise<boolean> {
  try {
    return await chrome.permissions.request({ origins: [VIENEU_ORIGIN] });
  } catch {
    return chrome.permissions.contains({ origins: [VIENEU_ORIGIN] });
  }
}

function bindRangeLabel(id: string, labelId: string, fmt: (v: number) => string) {
  const el = input(id);
  const upd = () => ($(labelId).textContent = fmt(Number(el.value)));
  el.addEventListener('input', upd);
  upd();
}

async function ensureHostPermission(url: string): Promise<boolean> {
  try {
    const u = new URL(url);
    const origin = `${u.protocol}//${u.host}/*`;
    // Gọi request ngay (không await trước đó) để giữ user-gesture; nếu đã cấp, Chrome trả true luôn.
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    return false;
  }
}

async function requestOrigins(url: string, vieneu: boolean): Promise<boolean> {
  if (!vieneu) return ensureHostPermission(url);
  let origins = [VIENEU_ORIGIN];
  try {
    const u = new URL(url);
    origins = [`${u.protocol}//${u.host}/*`, VIENEU_ORIGIN];
  } catch {
    /* url lỗi: chỉ xin VieNeu */
  }
  try {
    return await chrome.permissions.request({ origins });
  } catch {
    return chrome.permissions.contains({ origins });
  }
}

async function save(): Promise<boolean> {
  const mode = (document.querySelector<HTMLInputElement>('input[name=mode]:checked')?.value ?? 'direct') as Settings['mode'];
  const patch: Partial<Settings> = {
    mode,
    llmBaseUrl: input('llmBaseUrl').value.trim(),
    llmModel: input('llmModel').value.trim(),
    serverUrl: input('serverUrl').value.trim(),
    sourceLang: $<HTMLSelectElement>('sourceLang').value,
    maxRate: Number(input('maxRate').value),
    pitch: Number(input('pitch').value),
  };
  patch.ttsProvider = ttsProvider();
  patch.vieneuVoice = $<HTMLSelectElement>('vieneuVoice').value || 'Ban Mai';
  const url = mode === 'direct' ? patch.llmBaseUrl! : patch.serverUrl!;
  // permissions.request phải chạy ngay trong user-gesture: gộp cả 2 origin vào một lần xin quyền.
  const vn = patch.ttsProvider === 'vieneu';
  const granted = await requestOrigins(url, vn);
  await saveSettings(patch);
  if (vn && granted && !allVoices.length) void loadVoices(patch.vieneuVoice);
  await saveSecrets({
    llmApiKey: input('llmApiKey').value.trim(),
    licenseKey: input('licenseKey').value.trim(),
    vieneuApiKey: input('vieneuApiKey').value.trim(),
  });
  const r = $('result');
  if (!granted) {
    r.className = 'err';
    r.textContent = 'Đã lưu, nhưng chưa được cấp quyền truy cập máy chủ này.';
    return false;
  }
  r.className = 'ok';
  r.textContent = 'Đã lưu';
  return true;
}

async function main() {
  const [s, sec] = await Promise.all([getSettings(), getSecrets()]);
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name=mode]')) {
    r.checked = r.value === s.mode;
    r.addEventListener('change', () => setMode(r.value as Settings['mode']));
  }
  setMode(s.mode);
  input('llmBaseUrl').value = s.llmBaseUrl;
  input('llmModel').value = s.llmModel;
  input('llmApiKey').value = sec.llmApiKey;
  input('serverUrl').value = s.serverUrl;
  input('licenseKey').value = sec.licenseKey;
  const src = $<HTMLSelectElement>('sourceLang');
  for (const l of LANGUAGES) src.add(new Option(l.name, l.code));
  src.value = s.sourceLang;
  input('maxRate').value = String(s.maxRate);
  input('pitch').value = String(s.pitch);
  input('vieneuApiKey').value = sec.vieneuApiKey;
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name=ttsProvider]')) {
    r.checked = r.value === s.ttsProvider;
    r.addEventListener('change', () => setTts(r.value as TtsProvider));
  }
  setTts(s.ttsProvider);
  void loadVoices(s.vieneuVoice);
  const rerender = () => renderVoices($<HTMLSelectElement>('vieneuVoice').value || s.vieneuVoice);
  $('vnRegion').addEventListener('change', rerender);
  $('vnGender').addEventListener('change', rerender);
  $('vnRefresh').addEventListener('click', async () => {
    await ensureVieneuPermission();
    await saveSecrets({ vieneuApiKey: input('vieneuApiKey').value.trim() });
    await loadVoices($<HTMLSelectElement>('vieneuVoice').value || s.vieneuVoice, true);
  });
  $('vnPreview').addEventListener('click', async () => {
    const granted = await ensureVieneuPermission();
    if (!granted) return info('err', 'Cần cấp quyền truy cập api.vieneu.io');
    await saveSecrets({ vieneuApiKey: input('vieneuApiKey').value.trim() });
    const st = await getSettings();
    const voice = $<HTMLSelectElement>('vieneuVoice').value;
    info('hint', `Đang tạo giọng ${voice}…`);
    const t0 = Date.now();
    const r: any = await chrome.runtime.sendMessage({
      type: 'vieneu.preview',
      voice,
      text: 'Xin chào, đây là giọng thuyết minh thử nghiệm của VietSub, dùng công nghệ VieNeu.',
      rate: st.rate,
      volume: st.ttsVolume,
    });
    if (r?.error && !r.event) return info('err', r.error);
    info(r?.ok ? 'ok' : 'err', r?.ok ? `${voice}: ${r.cached ? 'lấy từ bộ nhớ đệm' : `tạo trong ${((Date.now() - t0 - r.ms) / 1000).toFixed(1)}s`}, dài ${r.duration.toFixed(1)}s` : `Lỗi phát: ${r?.error ?? r?.event}`);
  });
  $('vnBalance').addEventListener('click', async () => {
    const granted = await ensureVieneuPermission();
    if (!granted) return info('err', 'Cần cấp quyền truy cập api.vieneu.io');
    await saveSecrets({ vieneuApiKey: input('vieneuApiKey').value.trim() });
    const r: any = await chrome.runtime.sendMessage({ type: 'vieneu.account' });
    if (!r?.ok) return info('err', r?.error ?? 'Lỗi');
    const chars = Math.floor((r.spendable ?? 0) / 2.21);
    info('ok', `Còn ${Number(r.spendable ?? 0).toLocaleString('vi-VN')} token có thể dùng (≈ ${chars.toLocaleString('vi-VN')} ký tự ≈ ${(chars / 40000).toFixed(1)} giờ video thoại liên tục)`);
  });
  bindRangeLabel('maxRate', 'maxRateVal', (v) => `${v.toFixed(1)}×`);
  bindRangeLabel('pitch', 'pitchVal', (v) => v.toFixed(2));

  $('save').addEventListener('click', () => void save());
  $('test').addEventListener('click', async () => {
    if (!(await save())) return;
    const r = $('result');
    r.className = 'hint';
    r.textContent = 'Đang kiểm tra…';
    const res: any = await chrome.runtime.sendMessage({ type: 'testConnection' });
    r.className = res?.ok ? 'ok' : 'err';
    r.textContent = res?.message ?? 'Lỗi không xác định';
  });
  $('checkAcct').addEventListener('click', async () => {
    await save();
    const el = $('acct');
    const res: any = await chrome.runtime.sendMessage({ type: 'account' });
    if (!res?.ok) {
      el.className = 'err';
      el.textContent = res?.error ?? 'Lỗi';
      return;
    }
    el.className = 'ok';
    el.textContent = `${res.name ?? ''} · Gói ${res.usage.plan}: đã dùng ${res.usage.used.toLocaleString()}/${res.usage.limit.toLocaleString()} ký tự tháng này`;
  });
  $('testVoice').addEventListener('click', async () => {
    const st = await getSettings();
    const lang = getLanguage(st.targetLang);
    const voices = (await chrome.tts.getVoices()).filter((v) => v.lang?.toLowerCase().startsWith(lang.code));
    $('voiceInfo').textContent = voices.length
      ? `${voices.length} giọng ${lang.name} khả dụng`
      : `Máy chưa có giọng ${lang.name}. macOS: Cài đặt → Trợ năng → Nội dung được đọc → Giọng hệ thống → Quản lý giọng. Windows: Settings → Time & language → Speech.`;
    const sample: Record<string, string> = {
      vi: 'Xin chào, đây là giọng thuyết minh thử nghiệm.',
      en: 'Hello, this is a sample dubbing voice.',
    };
    await chrome.runtime.sendMessage({
      type: 'tts.speak',
      text: sample[lang.code] ?? sample.en,
      lang: lang.tts,
      voiceName: st.voiceName,
      rate: st.rate,
      pitch: Number(input('pitch').value),
      volume: st.ttsVolume,
    });
  });
}

void main();
