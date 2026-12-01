import { getLanguage } from '../../shared/languages.ts';
import { sampleText } from '../../shared/rexapf.ts';
import { getSettings, saveSettings } from '../../shared/storage.ts';
import type { DubStatus, Settings, TtsProvider, VieneuVoice } from '../../shared/types.ts';
import { ICON, hydrateIcons } from '../ui/icons.ts';
import { chromeVoiceItems, languageItems, rexapfItems, vieneuItems, vieneuTriggerSub, VOICE_CHIPS } from '../ui/items.ts';
import { Segmented, Select, bindSlider } from '../ui/select.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function recentLangs(): Promise<string[]> {
  const r = await chrome.storage.local.get('recentLangs');
  return Array.isArray(r.recentLangs) ? r.recentLangs : [];
}
async function pushRecent(code: string) {
  const list = [code, ...(await recentLangs()).filter((c) => c !== code)].slice(0, 3);
  await chrome.storage.local.set({ recentLangs: list });
}

async function refreshStatus() {
  const tab = await activeTab();
  const dot = $('dot');
  const text = $('statusText');
  const pill = $('voicePill');
  const box = $('progressBox');
  const idle = (msg: string) => {
    dot.className = 'dot';
    text.textContent = msg;
    pill.hidden = true;
    box.hidden = true;
  };
  if (!tab?.id || !tab.url?.match(/^https:\/\/((www|m)\.youtube|x|twitter|www\.xiaohongshu|www\.rednote|www\.douyin)\.com\//)) return idle('Mở video YouTube, X, Xiaohongshu hoặc Douyin để bắt đầu');
  let s: DubStatus;
  try {
    s = (await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' })) as DubStatus;
  } catch {
    return idle('Tải lại trang (F5) để kích hoạt');
  }
  dot.className = `dot ${s.state === 'ready' ? 'ready' : s.state === 'loading' ? 'loading' : s.state === 'error' ? 'error' : ''}`;
  text.textContent = s.message;
  text.title = s.message;
  if (s.voice) {
    const vn = /^(VieNeu|RexAPF)/.test(s.voice);
    pill.className = `pill${vn ? ' ai' : ''}`;
    pill.innerHTML = `${vn ? ICON.wave : ICON.chrome}<span></span>`;
    pill.querySelector('span')!.textContent = s.voice;
    pill.hidden = false;
  } else pill.hidden = true;
  if (s.cues) {
    box.hidden = false;
    const pct = (n: number) => `${Math.min(100, (n / s.cues) * 100)}%`;
    $('pSpoken').style.width = pct(s.spoken);
    $('pTrans').style.width = `calc(${pct(s.translated)} - ${pct(s.spoken)})`;
    $('progText').textContent = `Đã đọc ${s.spoken} · Đã dịch ${s.translated}/${s.cues} câu`;
    $('trackText').textContent = s.track ? `${s.track.name}${s.track.kind === 'asr' && !/tự động/i.test(s.track.name) ? ' · tự động' : ''}` : '';
  } else box.hidden = true;
}

async function main() {
  hydrateIcons();
  const s = await getSettings();
  document.body.classList.toggle('off', !s.enabled);

  // ---- Ngôn ngữ đích ----
  const lang = new Select($('targetLang'), {
    searchable: true,
    searchPlaceholder: 'Tìm ngôn ngữ…',
    onChange: async (v) => {
      await saveSettings({ targetLang: v, voiceName: '' });
      await pushRecent(v);
      lang.setItems(languageItems(await recentLangs()), v);
      chromeVoice.setItems(await chromeVoiceItems(v), '');
      await saveSettings({ rexapfVoice: '' });
      rxVoice.setItems(rexapfItems(v), '');
      syncVnAvail();
      updateProvider(provider.value as TtsProvider);
    },
  });
  lang.setItems(languageItems(await recentLangs()), s.targetLang);

  // ---- Giọng Chrome ----
  const chromeVoice = new Select($('voiceName'), {
    tall: true,
    searchable: true,
    searchPlaceholder: 'Tìm giọng…',
    emptyText: 'Không có giọng phù hợp',
    onChange: (v) => void saveSettings({ voiceName: v }),
  });
  chromeVoice.setItems(await chromeVoiceItems(s.targetLang), s.voiceName);

  // ---- Giọng RexAPF ----
  let rxPlaying = false;
  const rxVoice = new Select($('rexapfVoice'), {
    tall: true,
    searchable: true,
    searchPlaceholder: 'Tìm giọng…',
    emptyText: 'Không có giọng phù hợp',
    trailing: (it) =>
      `<button type="button" class="play" data-action="play" title="Nghe thử ${it.label}" aria-label="Nghe thử ${it.label}">${ICON.play}</button>`,
    onAction: async (_a, it) => {
      if (rxPlaying) return;
      rxPlaying = true;
      const st = await getSettings();
      await chrome.runtime
        .sendMessage({ type: 'ai.preview', provider: 'rexapf', voice: it.value, text: sampleText(st.targetLang), rate: st.rate, volume: st.ttsVolume })
        .catch(() => null);
      rxPlaying = false;
    },
    onChange: (v) => void saveSettings({ rexapfVoice: v }),
  });
  rxVoice.setItems(rexapfItems(s.targetLang), s.rexapfVoice);

  // ---- Giọng VieNeu ----
  let voices: VieneuVoice[] = [];
  let playing = '';
  const vnVoice = new Select($('vieneuVoice'), {
    tall: true,
    searchable: true,
    searchPlaceholder: 'Tìm theo tên, phong cách…',
    chips: VOICE_CHIPS,
    limit: 250,
    maxMenuHeight: 420,
    footNote: 'Bấm ▶ để nghe thử · mỗi lần nghe thử tính ~50 ký tự (đã nghe thì lấy lại từ bộ nhớ đệm)',
    emptyText: 'Không tìm thấy giọng',
    trailing: (it) =>
      `<button type="button" class="play${playing === it.value ? ' busy' : ''}" data-action="play" title="Nghe thử ${it.label}" aria-label="Nghe thử ${it.label}">${ICON.play}</button>`,
    onAction: async (_a, it) => {
      if (playing) return;
      playing = it.value;
      vnVoice.refresh();
      const st = await getSettings();
      await chrome.runtime
        .sendMessage({ type: 'ai.preview', provider: 'vieneu', voice: it.value, text: `Xin chào, tôi là ${it.label}. Đây là giọng thuyết minh của RexAPF Translate.`, rate: st.rate, volume: st.ttsVolume })
        .catch(() => null);
      playing = '';
      vnVoice.refresh();
    },
    onChange: (v) => {
      void saveSettings({ vieneuVoice: v });
      setVnTrigger(v);
    },
  });
  const setVnTrigger = (v: string) => {
    const items = vieneuItems(voices, v);
    const sub = vieneuTriggerSub(voices, v);
    vnVoice.setItems(items.map((i) => (i.value === v && sub ? { ...i, triggerSub: sub } : i)), v);
  };
  setVnTrigger(s.vieneuVoice);

  let hasKey = true;
  let hasRxKey = true;
  const updateProvider = (p: TtsProvider) => {
    chromeVoice.root.hidden = p !== 'chrome';
    rxVoice.root.hidden = p !== 'rexapf';
    vnVoice.root.hidden = p !== 'vieneu';
    $('vnNotice').hidden = p !== 'vieneu' || hasKey;
    $('rxNotice').hidden = p !== 'rexapf' || hasRxKey;
  };
  const provider = new Segmented($('ttsProvider'), (v) => {
    updateProvider(v as TtsProvider);
    void saveSettings({ ttsProvider: v as TtsProvider });
  });
  provider.set(s.ttsProvider);
  updateProvider(s.ttsProvider);
  // Giọng VieNeu chỉ hỗ trợ tiếng Việt.
  const vnBtn = $('ttsProvider').querySelector<HTMLElement>('[data-value=vieneu]')!;
  const syncVnAvail = () => {
    const vi = getLanguage(lang.value).code === 'vi';
    vnBtn.title = vi ? '' : 'VieNeu chỉ đọc tiếng Việt';
  };
  syncVnAvail();
  void (async () => {
    const [r, sec]: [any, any] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'vieneu.voices' }).catch(() => null),
      chrome.storage.local.get('secrets'),
    ]);
    voices = r?.voices ?? [];
    setVnTrigger(vnVoice.value || s.vieneuVoice);
    hasKey = !!sec?.secrets?.vieneuApiKey;
    hasRxKey = !!sec?.secrets?.rexapfApiKey;
    updateProvider(provider.value as TtsProvider);
  })();

  // ---- Bộ dịch ----
  const engine = new Segmented($('engine'), (v) => void saveSettings({ engine: v as Settings['engine'] }));
  engine.set(s.engine);

  // ---- Bật/tắt & phụ đề ----
  const enabled = $<HTMLInputElement>('enabled');
  enabled.checked = s.enabled;
  enabled.addEventListener('change', () => {
    document.body.classList.toggle('off', !enabled.checked);
    void saveSettings({ enabled: enabled.checked });
  });
  const subs = $<HTMLInputElement>('showSubtitles');
  subs.checked = s.showSubtitles;
  subs.addEventListener('change', () => void saveSettings({ showSubtitles: subs.checked }));

  // ---- Thanh trượt ----
  const range = (id: 'rate' | 'duckVolume' | 'ttsVolume', out: string, fmt: (v: number) => string) => {
    const el = $<HTMLInputElement>(id);
    el.value = String(s[id]);
    bindSlider(el, $(out), fmt);
    el.addEventListener('input', () => void saveSettings({ [id]: Number(el.value) } as Partial<Settings>));
  };
  range('rate', 'rateVal', (v) => `${v.toFixed(2)}×`);
  range('duckVolume', 'duckVal', (v) => `${Math.round(v * 100)}%`);
  range('ttsVolume', 'ttsVal', (v) => `${Math.round(v * 100)}%`);

  // Nhớ trạng thái mở/đóng của nhóm "Âm thanh & hiển thị".
  const box = $<HTMLDetailsElement>('audioBox');
  box.open = localStorage.getItem('audioBoxOpen') !== '0';
  box.addEventListener('toggle', () => localStorage.setItem('audioBoxOpen', box.open ? '1' : '0'));

  $('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  for (const id of ['vnSetup', 'rxSetup'])
    $(id).addEventListener('click', (e) => {
      e.preventDefault();
      void chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#voice') });
    });
  $('reload').addEventListener('click', async () => {
    const tab = await activeTab();
    if (tab?.id) await chrome.tabs.sendMessage(tab.id, { type: 'reload' }).catch(() => {});
    setTimeout(refreshStatus, 300);
  });

  await refreshStatus();
  setInterval(refreshStatus, 1000);
}

void main();
