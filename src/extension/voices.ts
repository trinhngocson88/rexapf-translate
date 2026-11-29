import { baseLang, getLanguage } from '../shared/languages.ts';

/** Điền danh sách giọng chrome.tts phù hợp với ngôn ngữ đích vào <select>. */
export async function fillVoices(select: HTMLSelectElement, targetLang: string, current: string) {
  const voices = await chrome.tts.getVoices();
  const want = baseLang(getLanguage(targetLang).tts);
  const matched = voices.filter((v) => v.lang && baseLang(v.lang) === want);
  select.innerHTML = '';
  const auto = new Option(matched.length ? 'Tự động (giọng mặc định của ngôn ngữ)' : 'Tự động — máy chưa có giọng cho ngôn ngữ này', '');
  select.add(auto);
  for (const v of matched) {
    const tag = v.remote ? ' · online' : '';
    select.add(new Option(`${v.voiceName} (${v.lang})${tag}`, v.voiceName ?? ''));
  }
  select.value = matched.some((v) => v.voiceName === current) ? current : '';
  return matched.length;
}
