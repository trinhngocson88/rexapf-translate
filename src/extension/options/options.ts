import { getLanguage, LANGUAGES } from '../../shared/languages.ts';
import { getSecrets, getSettings, saveSecrets, saveSettings } from '../../shared/storage.ts';
import type { Settings } from '../../shared/types.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);

function setMode(mode: Settings['mode']) {
  document.body.classList.remove('direct', 'server');
  document.body.classList.add(mode);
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
  const url = mode === 'direct' ? patch.llmBaseUrl! : patch.serverUrl!;
  const granted = await ensureHostPermission(url); // phải là await đầu tiên trong handler click
  await saveSettings(patch);
  await saveSecrets({ llmApiKey: input('llmApiKey').value.trim(), licenseKey: input('licenseKey').value.trim() });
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
