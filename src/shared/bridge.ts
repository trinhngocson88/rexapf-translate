import type { DouyinAweme } from './douyin.ts';
import type { XhsNote } from './xhs.ts';

/** Kênh postMessage giữa page-hook (MAIN world) và content script (ISOLATED world). */
export const BRIDGE = 'rexapf-vietsub';

export interface CaptionTrackInfo {
  baseUrl: string;
  languageCode: string;
  kind: string; // 'asr' = tự động
  name: string;
  vssId: string;
  isTranslatable: boolean;
  /** Phụ đề mặc định của audio đang phát (video lồng tiếng nhiều ngôn ngữ: chỉ track này là gốc). */
  isDefault?: boolean;
}

export interface PlayerInfo {
  videoId: string;
  title: string;
  tracks: CaptionTrackInfo[];
  isLive: boolean;
}

export type HookRequest =
  | { kind: 'player' }
  | { kind: 'captions'; videoId: string; baseUrl: string; languageCode: string; tlang?: string }
  /** X: master playlist (m3u8) player đã tải cho mediaId. */
  | { kind: 'hls'; mediaId: string }
  /** X: tải file từ video.twimg.com trong ngữ cảnh trang (CDN chỉ cho phép origin x.com). */
  | { kind: 'fetchText'; url: string }
  /** X: tải nhị phân (segment audio fMP4) từ video.twimg.com. */
  | { kind: 'fetchBytes'; url: string }
  /** Xiaohongshu: thông tin video của ghi chú (từ state trang / API feed). */
  | { kind: 'xhsNote'; noteId: string }
  /** Douyin: thông tin video (aweme) từ API / SSR của trang. */
  | { kind: 'douyinAweme'; awemeId: string };

export type HookResponse =
  | { kind: 'player'; info: PlayerInfo | null }
  | { kind: 'captions'; ok: true; json: unknown }
  | { kind: 'captions'; ok: false; error: string }
  | { kind: 'hls'; master: { url: string; text: string } | null }
  | { kind: 'fetchText'; ok: true; text: string }
  | { kind: 'fetchText'; ok: false; error: string }
  | { kind: 'fetchBytes'; ok: true; bytes: ArrayBuffer }
  | { kind: 'fetchBytes'; ok: false; error: string }
  | { kind: 'xhsNote'; note: XhsNote | null }
  | { kind: 'douyinAweme'; aweme: DouyinAweme | null };

export interface BridgeEnvelope {
  channel: typeof BRIDGE;
  dir: 'toHook' | 'toContent';
  id: number;
  payload: HookRequest | HookResponse;
}
