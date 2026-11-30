import { DEFAULT_SECRETS, DEFAULT_SETTINGS, type Secrets, type Settings } from './types.ts';

export async function getSettings(): Promise<Settings> {
  const s = await chrome.storage.sync.get('settings');
  return { ...DEFAULT_SETTINGS, ...((s.settings as Partial<Settings>) ?? {}) };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const cur = await getSettings();
  const next = { ...cur, ...patch };
  await chrome.storage.sync.set({ settings: next });
  return next;
}

export async function getSecrets(): Promise<Secrets> {
  const s = await chrome.storage.local.get('secrets');
  return { ...DEFAULT_SECRETS, ...((s.secrets as Partial<Secrets>) ?? {}) };
}

export async function saveSecrets(patch: Partial<Secrets>): Promise<Secrets> {
  const cur = await getSecrets();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ secrets: next });
  return next;
}

// ---- Cache bản dịch theo video (chrome.storage.local, giới hạn số video) ----
const CACHE_INDEX = 'cacheIndex';
const MAX_CACHED_VIDEOS = 150;

export async function cacheGet(key: string): Promise<Record<number, string>> {
  const k = `cache:${key}`;
  const r = await chrome.storage.local.get(k);
  return (r[k] as Record<number, string>) ?? {};
}

export async function cacheSet(key: string, data: Record<number, string>): Promise<void> {
  const k = `cache:${key}`;
  const r = await chrome.storage.local.get(CACHE_INDEX);
  let index = ((r[CACHE_INDEX] as string[]) ?? []).filter((x) => x !== k);
  index.push(k);
  const evict = index.length > MAX_CACHED_VIDEOS ? index.slice(0, index.length - MAX_CACHED_VIDEOS) : [];
  index = index.slice(-MAX_CACHED_VIDEOS);
  if (evict.length) await chrome.storage.local.remove(evict);
  await chrome.storage.local.set({ [k]: data, [CACHE_INDEX]: index });
}

// ---- Cache bản nhận dạng giọng nói (video không có phụ đề) ----
const STT_INDEX = 'sttIndex';
const MAX_STT_VIDEOS = 60;
export interface SttTranscript {
  lang: string;
  cues: { start: number; end: number; text: string }[];
}

export async function sttCacheGet(key: string): Promise<SttTranscript | null> {
  const k = `stt:${key}`;
  const r = await chrome.storage.local.get(k);
  return (r[k] as SttTranscript) ?? null;
}

export async function sttCacheSet(key: string, data: SttTranscript): Promise<void> {
  const k = `stt:${key}`;
  const r = await chrome.storage.local.get(STT_INDEX);
  let index = ((r[STT_INDEX] as string[]) ?? []).filter((x) => x !== k);
  index.push(k);
  const evict = index.length > MAX_STT_VIDEOS ? index.slice(0, index.length - MAX_STT_VIDEOS) : [];
  index = index.slice(-MAX_STT_VIDEOS);
  if (evict.length) await chrome.storage.local.remove(evict);
  await chrome.storage.local.set({ [k]: data, [STT_INDEX]: index });
}
