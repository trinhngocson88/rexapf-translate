import { describe, expect, it } from 'vitest';
import { json3ToCues, parseTimedtext, transcriptToJson3 } from '../src/shared/captions.ts';

describe('parseTimedtext: mọi định dạng YouTube', () => {
  it('json3', () => {
    const j = parseTimedtext(JSON.stringify({ events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello world.' }] }] }));
    expect(json3ToCues(j!)[0]).toMatchObject({ start: 1, text: 'Hello world.' });
  });

  it('json3 rỗng → null', () => {
    expect(parseTimedtext('')).toBeNull();
    expect(parseTimedtext('{"events":[]}')).toBeNull();
    expect(parseTimedtext('{"wireMagic":"pb3","pens":[{}]}')).toBeNull();
  });

  it('srv3 có mốc thời gian từng từ', () => {
    const xml = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>
<p t="1200" d="2500" w="1"><s ac="0">All</s><s t="400" ac="0"> code</s><s t="800"> is slop.</s></p>
<p t="4000" d="1500">It&#39;s &amp; fine.</p></body></timedtext>`;
    const j = parseTimedtext(xml)!;
    expect(j.events).toHaveLength(2);
    expect(j.events![0]!.segs![1]).toEqual({ utf8: ' code', tOffsetMs: 400 });
    const cues = json3ToCues(j);
    expect(cues.map((c) => c.text).join(' ')).toBe("All code is slop. It's & fine.");
  });

  it('srv1 (mã hóa entity 2 lần)', () => {
    const xml = `<transcript><text start="0.5" dur="2.1">I&amp;#39;m here.</text><text start="3" dur="1">Bye.</text></transcript>`;
    const j = parseTimedtext(xml)!;
    expect(j.events![0]).toMatchObject({ tStartMs: 500, dDurationMs: 2100, segs: [{ utf8: "I'm here." }] });
  });
});

describe('transcriptToJson3', () => {
  it('lấy transcriptSegmentRenderer ở mọi độ sâu, sắp theo thời gian', () => {
    const seg = (s: number, e: number, t: string) => ({ transcriptSegmentRenderer: { startMs: String(s), endMs: String(e), snippet: { runs: [{ text: t }] } } });
    const resp = {
      actions: [{ updateEngagementPanelAction: { content: { transcriptRenderer: { content: { transcriptSearchPanelRenderer: { body: {
        transcriptSegmentListRenderer: { initialSegments: [seg(3000, 5000, 'Second.'), { transcriptSectionHeaderRenderer: {} }, seg(0, 2500, 'First.')] },
      } } } } } } }],
    };
    const j = transcriptToJson3(resp)!;
    expect(j.events!.map((e) => [e.tStartMs, e.dDurationMs, e.segs![0]!.utf8])).toEqual([[0, 2500, 'First.'], [3000, 2000, 'Second.']]);
    expect(transcriptToJson3({})).toBeNull();
  });
});
