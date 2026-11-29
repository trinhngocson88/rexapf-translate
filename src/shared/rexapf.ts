/**
 * RexAPF Voice: đọc thuyết minh qua máy chủ RexAPF (9router-mod), endpoint OpenAI-compatible
 * POST {base}/v1/audio/speech với model "edge-tts/<giọng>" — cùng engine với tính năng "Trò chuyện".
 * Thuần (không dùng chrome.*) để kiểm thử được.
 */
import { REX_VOICES, type RexVoiceRow } from './rexapf-voices.ts';
import type { SynthResult } from './types.ts';

export const REXAPF_DEFAULT_BASE = 'https://rexapf.com';
export const REXAPF_KEYS_URL = 'https://rexapf.com/api-gateway/dashboard/keys';
/** Server chỉ nhận câu ngắn hợp lý; câu thuyết minh dài hơn thế này gần như không có. */
export const REXAPF_MAX_CHARS = 1000;

export interface RexVoice {
  id: string;
  name: string;
  lang: string;
  gender: 'f' | 'm';
  locale: string;
}

const toVoice = ([lang, id, name, gender, locale]: RexVoiceRow): RexVoice => ({ id, name, lang, gender, locale });
export const REXAPF_VOICES: RexVoice[] = REX_VOICES.map(toVoice);

export function rexVoicesFor(lang: string): RexVoice[] {
  return REXAPF_VOICES.filter((v) => v.lang === lang);
}

/** Giọng thực dùng: giọng đã chọn nếu đúng ngôn ngữ đích, nếu không thì giọng mặc định (nữ đầu tiên). */
export function resolveRexVoice(chosen: string, targetLang: string): string {
  const list = rexVoicesFor(targetLang);
  if (chosen && list.some((v) => v.id === chosen)) return chosen;
  return (list.find((v) => v.gender === 'f') ?? list[0] ?? REXAPF_VOICES[0]!).id;
}

export function rexVoiceName(id: string): string {
  return REXAPF_VOICES.find((v) => v.id === id)?.name ?? id;
}

export function rexapfSpeechUrl(base: string): string {
  return `${(base || REXAPF_DEFAULT_BASE).replace(/\/+$/, '')}/v1/audio/speech`;
}

export function rexapfSpeechBody(text: string, voice: string) {
  return { model: `edge-tts/${voice}`, input: text.slice(0, REXAPF_MAX_CHARS) };
}

/** Diễn giải lỗi HTTP của RexAPF thành thông báo tiếng Việt + có nên tạm chuyển hẳn sang giọng Chrome không. */
export function mapRexapfError(status: number, bodyText: string, retryAfter: string | null): Extract<SynthResult, { ok: false }> {
  let detail = '';
  let code = '';
  try {
    const j = JSON.parse(bodyText);
    detail = String(j?.error?.message ?? j?.message ?? '');
    code = String(j?.error?.code ?? '');
  } catch {
    detail = bodyText.slice(0, 160);
  }
  const ra = retryAfter ? Number(retryAfter) : undefined;
  switch (status) {
    case 401:
      return { ok: false, fatal: true, error: code === 'api_key_revoked' ? 'API key RexAPF đã bị thu hồi' : 'API key RexAPF không hợp lệ' };
    case 402:
      return { ok: false, fatal: true, error: 'Tài khoản RexAPF hết credit hoặc gói đã hết hạn' };
    case 403:
      return { ok: false, fatal: true, error: `RexAPF từ chối yêu cầu${detail ? ` (${detail})` : ''}` };
    case 429:
      return { ok: false, fatal: false, retryAfter: Number.isFinite(ra) ? ra : 5, error: 'RexAPF: vượt giới hạn tốc độ, thử lại sau…' };
    case 502:
    case 503:
      return { ok: false, fatal: false, retryAfter: Number.isFinite(ra) ? ra : 3, error: 'Máy chủ giọng RexAPF đang bận, thử lại…' };
    default:
      return { ok: false, fatal: false, error: `RexAPF HTTP ${status}${detail ? `: ${detail}` : ''}` };
  }
}

/** Câu nghe thử theo ngôn ngữ đích. */
const SAMPLES: Record<string, string> = {
  vi: 'Xin chào, đây là giọng thuyết minh của RexAPF Translate.',
  en: 'Hello, this is the RexAPF Translate dubbing voice.',
  zh: '你好，这是 RexAPF Translate 的配音。',
  ja: 'こんにちは、RexAPF Translate の吹き替え音声です。',
  ko: '안녕하세요, RexAPF Translate 더빙 음성입니다.',
  th: 'สวัสดี นี่คือเสียงพากย์ของ RexAPF Translate',
  id: 'Halo, ini suara sulih suara RexAPF Translate.',
  fr: 'Bonjour, voici la voix de doublage de RexAPF Translate.',
  de: 'Hallo, das ist die Synchronstimme von RexAPF Translate.',
  es: 'Hola, esta es la voz de doblaje de RexAPF Translate.',
  pt: 'Olá, esta é a voz de dublagem do RexAPF Translate.',
  ru: 'Здравствуйте, это голос озвучки RexAPF Translate.',
};

export function sampleText(lang: string): string {
  return SAMPLES[lang] ?? SAMPLES.en!;
}
