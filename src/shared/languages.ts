export interface Language {
  code: string; // mã nội bộ
  name: string; // tên hiển thị
  english: string; // tên tiếng Anh dùng trong prompt
  tts: string; // BCP-47 cho TTS
  yt: string; // mã tlang của YouTube
  cps: number; // số ký tự đọc được mỗi giây ở tốc độ 1.0 (ước lượng)
  flag: string;
  vn: string; // tên tiếng Việt (hiển thị phụ, dùng khi tìm kiếm)
}

export const LANGUAGES: Language[] = [
  { code: 'vi', name: 'Tiếng Việt', english: 'Vietnamese', tts: 'vi-VN', yt: 'vi', cps: 14, flag: '🇻🇳', vn: 'Tiếng Việt' },
  { code: 'en', name: 'English', english: 'English', tts: 'en-US', yt: 'en', cps: 15, flag: '🇬🇧', vn: 'Tiếng Anh' },
  { code: 'zh', name: '中文 (简体)', english: 'Simplified Chinese', tts: 'zh-CN', yt: 'zh-Hans', cps: 5, flag: '🇨🇳', vn: 'Tiếng Trung giản thể' },
  { code: 'ja', name: '日本語', english: 'Japanese', tts: 'ja-JP', yt: 'ja', cps: 7, flag: '🇯🇵', vn: 'Tiếng Nhật' },
  { code: 'ko', name: '한국어', english: 'Korean', tts: 'ko-KR', yt: 'ko', cps: 7, flag: '🇰🇷', vn: 'Tiếng Hàn' },
  { code: 'th', name: 'ภาษาไทย', english: 'Thai', tts: 'th-TH', yt: 'th', cps: 12, flag: '🇹🇭', vn: 'Tiếng Thái' },
  { code: 'id', name: 'Bahasa Indonesia', english: 'Indonesian', tts: 'id-ID', yt: 'id', cps: 15, flag: '🇮🇩', vn: 'Tiếng Indonesia' },
  { code: 'fr', name: 'Français', english: 'French', tts: 'fr-FR', yt: 'fr', cps: 15, flag: '🇫🇷', vn: 'Tiếng Pháp' },
  { code: 'de', name: 'Deutsch', english: 'German', tts: 'de-DE', yt: 'de', cps: 15, flag: '🇩🇪', vn: 'Tiếng Đức' },
  { code: 'es', name: 'Español', english: 'Spanish', tts: 'es-ES', yt: 'es', cps: 15, flag: '🇪🇸', vn: 'Tiếng Tây Ban Nha' },
  { code: 'pt', name: 'Português', english: 'Portuguese', tts: 'pt-BR', yt: 'pt', cps: 15, flag: '🇧🇷', vn: 'Tiếng Bồ Đào Nha' },
  { code: 'ru', name: 'Русский', english: 'Russian', tts: 'ru-RU', yt: 'ru', cps: 14, flag: '🇷🇺', vn: 'Tiếng Nga' },
];

export function getLanguage(code: string): Language {
  const base = baseLang(code);
  return LANGUAGES.find((l) => l.code === base) ?? LANGUAGES[0]!;
}

/** 'en-US' -> 'en', 'zh-Hans' -> 'zh' */
export function baseLang(code: string): string {
  return (code || '').toLowerCase().split(/[-_]/)[0] ?? '';
}

export function sameLang(a: string, b: string): boolean {
  return baseLang(a) === baseLang(b);
}
