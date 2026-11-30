/** Một câu phụ đề có mốc thời gian (giây). */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** Một đoạn nhỏ (từ/dòng) trước khi gộp thành câu. */
export interface Chunk {
  start: number;
  end: number;
  text: string;
}

export type Engine = 'llm' | 'youtube';
export type TtsProvider = 'chrome' | 'rexapf' | 'vieneu';
/** Nguồn giọng AI tạo file audio (phát qua offscreen). */
export type AiTtsProvider = Exclude<TtsProvider, 'chrome'>;
export type Mode = 'direct' | 'server';

/** Cài đặt đồng bộ (chrome.storage.sync) — không chứa bí mật. */
export interface Settings {
  enabled: boolean;
  targetLang: string;
  sourceLang: string; // 'auto' hoặc mã ngôn ngữ
  engine: Engine;
  voiceName: string; // '' = tự chọn theo ngôn ngữ
  rate: number; // tốc độ đọc cơ bản
  maxRate: number; // tốc độ tối đa khi cần đuổi kịp
  pitch: number;
  ttsVolume: number; // 0..1
  duckVolume: number; // 0..1: âm lượng gốc khi đang thuyết minh
  showSubtitles: boolean;
  mode: Mode;
  llmBaseUrl: string;
  llmModel: string;
  serverUrl: string;
  ttsProvider: TtsProvider; // nguồn giọng đọc
  vieneuVoice: string; // id giọng VieNeu (GET /v1/voices)
  vieneuBaseUrl: string;
  rexapfVoice: string; // id giọng edge-tts, '' = tự chọn theo ngôn ngữ đích
  rexapfBaseUrl: string;
  /** Video X không có phụ đề: nhận dạng giọng nói qua RexAPF (cần API key RexAPF). */
  sttEnabled: boolean;
}

/** Bí mật lưu riêng trong chrome.storage.local. */
export interface Secrets {
  llmApiKey: string;
  licenseKey: string;
  vieneuApiKey: string;
  rexapfApiKey: string;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  targetLang: 'vi',
  sourceLang: 'auto',
  engine: 'llm',
  voiceName: '',
  rate: 1.1,
  maxRate: 1.8,
  pitch: 1,
  ttsVolume: 1,
  duckVolume: 0.2,
  showSubtitles: true,
  mode: 'direct',
  llmBaseUrl: 'https://api.openai.com/v1',
  llmModel: 'gpt-4o-mini',
  serverUrl: 'http://localhost:8787',
  ttsProvider: 'chrome',
  vieneuVoice: 'Ban Mai',
  vieneuBaseUrl: 'https://api.vieneu.io/api/v1',
  rexapfVoice: '',
  rexapfBaseUrl: 'https://rexapf.com',
  sttEnabled: true,
};

export const DEFAULT_SECRETS: Secrets = { llmApiKey: '', licenseKey: '', vieneuApiKey: '', rexapfApiKey: '' };

export interface TranslateItem {
  text: string;
  dur: number; // thời lượng khả dụng (giây) để đọc câu này
}

export interface TranslateRequest {
  items: TranslateItem[];
  sourceLang: string;
  targetLang: string;
  context: string[];
  videoId?: string;
  title?: string;
}

export type DubState = 'idle' | 'loading' | 'ready' | 'nocaptions' | 'same-lang' | 'error' | 'disabled';

export interface DubStatus {
  state: DubState;
  message: string;
  videoId?: string;
  track?: { lang: string; kind: string; name: string };
  cues: number;
  translated: number;
  spoken: number;
  voice?: string; // nguồn giọng đang dùng, vd "VieNeu · Ban Mai"
  audioReady?: number; // số câu đã tạo sẵn audio (VieNeu)
}

// ---- Thông điệp gửi tới background ----
export type BgMessage =
  | { type: 'translate'; req: TranslateRequest }
  | {
      type: 'tts.speak';
      text: string;
      lang: string;
      voiceName: string;
      rate: number;
      pitch: number;
      volume: number;
    }
  | { type: 'tts.stop' }
  | { type: 'ai.synth'; provider: AiTtsProvider; text: string; voice?: string }
  | { type: 'ai.preview'; provider: AiTtsProvider; text: string; voice: string; rate: number; volume: number }
  | { type: 'rexapf.check' }
  /** Nhận dạng giọng nói một đoạn WAV 16 kHz (base64) qua RexAPF. */
  | { type: 'stt.transcribe'; wav: string; language: string }
  | { type: 'stt.info' }
  | { type: 'audio.play'; url: string; rate: number; volume: number }
  | { type: 'audio.stop' }
  | { type: 'vieneu.voices'; refresh?: boolean }
  | { type: 'vieneu.account' }
  | { type: 'vieneu.clearCache' }
  | { type: 'testConnection' }
  | { type: 'account' };

export type TtsResult = { ok: boolean; event: string; ms: number; error?: string };
export type TranslateResult =
  | { ok: true; translations: string[]; usage?: Usage }
  | { ok: false; error: string };

export interface Usage {
  plan: string;
  used: number;
  limit: number;
  periodStart: string;
}

/** Kết quả tạo giọng VieNeu. `fatal` = lỗi không thể tự khỏi (key sai, hết token…) → chuyển sang giọng Chrome. */
export type SynthResult =
  | { ok: true; url: string; duration: number; cached: boolean; chars: number }
  | { ok: false; error: string; fatal: boolean; retryAfter?: number };

export interface VieneuVoice {
  id: string;
  name?: string;
  description?: string;
  gender?: string | null;
  region?: string | null;
  kind: 'catalog' | 'cloned';
}
