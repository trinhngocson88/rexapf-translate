import { describe, expect, it } from 'vitest';
import { LANGUAGES } from '../src/shared/languages.ts';
import { mapRexapfError, resolveRexVoice, rexapfSpeechBody, rexapfSpeechUrl, rexVoicesFor, sampleText } from '../src/shared/rexapf.ts';

describe('RexAPF Voice helpers', () => {
  it('mọi ngôn ngữ của extension đều có giọng RexAPF và câu nghe thử', () => {
    for (const l of LANGUAGES) {
      expect(rexVoicesFor(l.code).length, l.code).toBeGreaterThan(0);
      expect(sampleText(l.code)).toBeTruthy();
    }
  });

  it('giọng mặc định tiếng Việt là Hoài My; giọng sai ngôn ngữ quay về mặc định', () => {
    expect(resolveRexVoice('', 'vi')).toBe('vi-VN-HoaiMyNeural');
    expect(resolveRexVoice('vi-VN-NamMinhNeural', 'vi')).toBe('vi-VN-NamMinhNeural');
    expect(resolveRexVoice('vi-VN-NamMinhNeural', 'en')).toMatch(/^en-/);
  });

  it('body và URL đúng chuẩn /v1/audio/speech của 9router-mod', () => {
    expect(rexapfSpeechUrl('https://rexapf.com/')).toBe('https://rexapf.com/v1/audio/speech');
    expect(rexapfSpeechUrl('')).toBe('https://rexapf.com/v1/audio/speech');
    expect(rexapfSpeechBody('Xin chào', 'vi-VN-HoaiMyNeural')).toEqual({ model: 'edge-tts/vi-VN-HoaiMyNeural', input: 'Xin chào' });
  });

  it('mapRexapfError: key/credit là lỗi dừng hẳn, 429/502 thì thử lại', () => {
    const bad = JSON.stringify({ error: { message: 'Invalid API key provided.', code: 'invalid_api_key' } });
    expect(mapRexapfError(401, bad, null)).toMatchObject({ fatal: true, error: 'API key RexAPF không hợp lệ' });
    expect(mapRexapfError(401, JSON.stringify({ error: { code: 'api_key_revoked' } }), null).error).toMatch(/thu hồi/);
    expect(mapRexapfError(402, '{}', null).fatal).toBe(true);
    expect(mapRexapfError(429, '', '7')).toMatchObject({ fatal: false, retryAfter: 7 });
    expect(mapRexapfError(502, '', null)).toMatchObject({ fatal: false, retryAfter: 3 });
  });
});
