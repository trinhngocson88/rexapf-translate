import { LANGUAGES } from '../../shared/languages.ts';
import { getSettings, saveSettings } from '../../shared/storage.ts';
import type { DubStatus, Settings } from '../../shared/types.ts';
import { fillVoices } from '../voices.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function refreshStatus() {
  const tab = await activeTab();
  const dot = $('dot');
  const text = $('statusText');
  const detail = $('statusDetail');
  if (!tab?.id || !tab.url?.match(/^https:\/\/(www|m)\.youtube\.com\//)) {
    dot.className = 'dot';
    text.textContent = 'Mở một video YouTube để bắt đầu';
    detail.textContent = '';
    return;
  }
  try {
    const s = (await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' })) as DubStatus;
    dot.className = `dot ${s.state === 'ready' ? 'ready' : s.state === 'loading' ? 'loading' : ''}`;
    text.textContent = s.message;
    const parts: string[] = [];
    if (s.track) parts.push(`Phụ đề nguồn: ${s.track.name} (${s.track.kind === 'asr' ? 'tự động' : 'thủ công'})`);
    if (s.cues) parts.push(`Đã dịch ${s.translated}/${s.cues} câu · đã đọc ${s.spoken}`);
    detail.textContent = parts.join(' — ');
  } catch {
    dot.className = 'dot';
    text.textContent = 'Hãy tải lại trang YouTube (F5) để kích hoạt';
    detail.textContent = '';
  }
}

function bindRange(id: keyof Settings, valId: string, fmt: (v: number) => string, s: Settings) {
  const el = $<HTMLInputElement>(id);
  const val = $(valId);
  el.value = String(s[id]);
  val.textContent = fmt(Number(el.value));
  el.addEventListener('input', () => {
    val.textContent = fmt(Number(el.value));
    void saveSettings({ [id]: Number(el.value) } as Partial<Settings>);
  });
}

async function main() {
  const s = await getSettings();
  const lang = $<HTMLSelectElement>('targetLang');
  for (const l of LANGUAGES) lang.add(new Option(l.name, l.code));
  lang.value = s.targetLang;

  const voice = $<HTMLSelectElement>('voiceName');
  await fillVoices(voice, s.targetLang, s.voiceName);
  lang.addEventListener('change', async () => {
    await saveSettings({ targetLang: lang.value, voiceName: '' });
    await fillVoices(voice, lang.value, '');
  });
  voice.addEventListener('change', () => void saveSettings({ voiceName: voice.value }));

  const enabled = $<HTMLInputElement>('enabled');
  enabled.checked = s.enabled;
  enabled.addEventListener('change', () => void saveSettings({ enabled: enabled.checked }));

  const subs = $<HTMLInputElement>('showSubtitles');
  subs.checked = s.showSubtitles;
  subs.addEventListener('change', () => void saveSettings({ showSubtitles: subs.checked }));

  for (const r of document.querySelectorAll<HTMLInputElement>('input[name=engine]')) {
    r.checked = r.value === s.engine;
    r.addEventListener('change', () => r.checked && void saveSettings({ engine: r.value as Settings['engine'] }));
  }

  bindRange('rate', 'rateVal', (v) => `${v.toFixed(2)}×`, s);
  bindRange('duckVolume', 'duckVal', (v) => `${Math.round(v * 100)}%`, s);
  bindRange('ttsVolume', 'ttsVal', (v) => `${Math.round(v * 100)}%`, s);

  $('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('reload').addEventListener('click', async () => {
    const tab = await activeTab();
    if (tab?.id) await chrome.tabs.sendMessage(tab.id, { type: 'reload' }).catch(() => {});
    setTimeout(refreshStatus, 300);
  });

  await refreshStatus();
  setInterval(refreshStatus, 1000);
}

void main();
