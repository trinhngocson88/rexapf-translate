/** Chuyển dữ liệu (ngôn ngữ, giọng RexAPF/VieNeu/Chrome) thành mục cho Select. */
import { LANGUAGES, baseLang, getLanguage } from '../../shared/languages.ts';
import { resolveRexVoice, rexVoiceName, rexVoicesFor } from '../../shared/rexapf.ts';
import type { VieneuVoice } from '../../shared/types.ts';
import { ICON, esc, initials } from './icons.ts';
import type { SelectChip, SelectItem } from './select.ts';

const REGION: Record<string, string> = { north: 'Bắc', central: 'Trung', south: 'Nam' };
const GROUP: Record<string, string> = { north: 'Miền Bắc', central: 'Miền Trung', south: 'Miền Nam' };

export function languageItems(recent: string[] = []): SelectItem[] {
  const rec = recent.filter((c, i) => recent.indexOf(c) === i && LANGUAGES.some((l) => l.code === c)).slice(0, 3);
  const mk = (code: string, group: string): SelectItem => {
    const l = getLanguage(code);
    return {
      value: l.code,
      label: l.name,
      sub: l.vn !== l.name ? l.vn : undefined,
      lead: `<span class="flag">${l.flag}</span>`,
      keywords: `${l.english} ${l.vn} ${l.code}`,
      group,
    };
  };
  // value trùng nhau không được, nên "gần đây" chỉ dùng để sắp lên đầu.
  return [
    ...rec.map((c) => mk(c, 'Dùng gần đây')),
    ...LANGUAGES.filter((l) => !rec.includes(l.code)).map((l) => mk(l.code, rec.length ? 'Tất cả ngôn ngữ' : '')),
  ].map((i) => (i.group ? i : { ...i, group: undefined }));
}

export function sourceLanguageItems(): SelectItem[] {
  return [
    { value: 'auto', label: 'Tự nhận diện', sub: 'Dùng ngôn ngữ phụ đề của video', lead: `<span class="avatar sys">${ICON.ai}</span>` },
    ...languageItems().map((i) => ({ ...i, group: undefined })),
  ];
}

function voiceStyle(v: VieneuVoice): string {
  return (v.description ?? '').split('·').slice(2).join('·').trim();
}

export function vieneuSub(v: VieneuVoice, withRegion = true): string {
  const g = v.gender === 'female' ? 'Nữ' : v.gender === 'male' ? 'Nam' : '';
  const r = withRegion && v.region ? (REGION[v.region] ?? v.region) : '';
  if (v.kind === 'cloned') return ['Giọng nhân bản', g].filter(Boolean).join(' · ');
  return [g, r ? `Miền ${r}` : '', voiceStyle(v)].filter(Boolean).join(' · ');
}

export function voiceAvatar(name: string, gender?: string | null): string {
  const cls = gender === 'female' ? 'f' : gender === 'male' ? 'm' : 'n';
  return `<span class="avatar ${cls}">${esc(initials(name))}</span>`;
}

export function vieneuItems(voices: VieneuVoice[], current: string): SelectItem[] {
  const order = (v: VieneuVoice) => (v.kind === 'cloned' ? 0 : v.region === 'north' ? 1 : v.region === 'central' ? 2 : v.region === 'south' ? 3 : 4);
  const sorted = [...voices].sort((a, b) => order(a) - order(b));
  const items = sorted.map<SelectItem>((v) => {
    const name = v.id;
    return {
      value: v.id,
      label: name,
      sub: vieneuSub(v, false) || undefined,
      lead: voiceAvatar(name, v.gender),
      group: v.kind === 'cloned' ? 'Giọng nhân bản của bạn' : GROUP[v.region ?? ''] ?? 'Khác',
      keywords: `${v.name ?? ''} ${v.description ?? ''} ${REGION[v.region ?? ''] ?? ''}`,
      tags: [v.kind, v.gender ?? '', v.region ?? ''],
    };
  });
  if (current && !items.some((i) => i.value === current)) {
    items.unshift({ value: current, label: current, sub: 'Đang dùng', lead: voiceAvatar(current), group: 'Đang dùng' });
  }
  return items;
}

/** Phụ đề đầy đủ của giọng (dùng ở trigger, có cả miền). */
export function vieneuTriggerSub(voices: VieneuVoice[], id: string): string | undefined {
  const v = voices.find((x) => x.id === id);
  return v ? vieneuSub(v, true) : undefined;
}

export const VOICE_CHIPS: SelectChip[] = [
  { id: 'all', label: 'Tất cả', test: () => true },
  { id: 'north', label: 'Bắc', test: (i) => !!i.tags?.includes('north') || !!i.tags?.includes('cloned') },
  { id: 'central', label: 'Trung', test: (i) => !!i.tags?.includes('central') || !!i.tags?.includes('cloned') },
  { id: 'south', label: 'Nam', test: (i) => !!i.tags?.includes('south') || !!i.tags?.includes('cloned') },
  { id: 'female', label: 'Nữ', test: (i) => !!i.tags?.includes('female') },
  { id: 'male', label: 'Nam giới', test: (i) => !!i.tags?.includes('male') },
];

export async function chromeVoiceItems(targetLang: string): Promise<SelectItem[]> {
  const voices = await chrome.tts.getVoices();
  const want = baseLang(getLanguage(targetLang).tts);
  const matched = voices.filter((v) => v.lang && baseLang(v.lang) === want);
  return [
    {
      value: '',
      label: 'Tự động',
      sub: matched.length ? 'Giọng mặc định của ngôn ngữ' : 'Máy chưa có giọng cho ngôn ngữ này',
      lead: `<span class="avatar sys">${ICON.chrome}</span>`,
    },
    ...matched.map<SelectItem>((v) => ({
      value: v.voiceName ?? '',
      label: v.voiceName ?? '',
      sub: [v.lang, v.remote ? 'online' : 'trên máy'].filter(Boolean).join(' · '),
      lead: voiceAvatar(v.voiceName ?? '?'),
    })),
  ];
}

/** Giọng RexAPF Voice cho ngôn ngữ đích ('' = tự chọn giọng mặc định). */
export function rexapfItems(targetLang: string): SelectItem[] {
  const list = rexVoicesFor(targetLang);
  const def = list.length ? rexVoiceName(resolveRexVoice('', targetLang)) : '';
  return [
    {
      value: '',
      label: 'Tự động',
      sub: list.length ? `Giọng mặc định · ${def}` : 'Chưa có giọng cho ngôn ngữ này',
      lead: `<span class="avatar sys">${ICON.wave}</span>`,
    },
    ...list.map<SelectItem>((v) => ({
      value: v.id,
      label: v.name,
      sub: `${v.gender === 'f' ? 'Nữ' : 'Nam'} · ${v.locale}`,
      lead: voiceAvatar(v.name, v.gender === 'f' ? 'female' : 'male'),
      keywords: `${v.id} ${v.locale}`,
      tags: [v.gender === 'f' ? 'female' : 'male'],
    })),
  ];
}
