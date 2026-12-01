# VietSub Thuyết minh — Chrome Extension

Nghe **thuyết minh** video YouTube, X, Xiaohongshu (rednote) và Douyin (抖音) sang ngôn ngữ bạn chọn (mặc định Tiếng Việt):
phụ đề video → AI dịch (API tương thích OpenAI) → giọng đọc miễn phí của Chrome, khớp theo thời gian video.

## Cài đặt (dev)

```bash
npm install
npm run build          # → dist/extension
```

Chrome → `chrome://extensions` → bật **Developer mode** → **Load unpacked** → chọn `dist/extension`.
Trang Cài đặt tự mở: nhập **Base URL / API key / Model** → *Lưu & kiểm tra kết nối*.

> Giọng Tiếng Việt: macOS dùng giọng hệ thống **Linh** (Cài đặt → Trợ năng → Nội dung được đọc → Giọng hệ thống → Quản lý giọng để tải bản chất lượng cao).
> Windows: Settings → Time & language → Speech → Add voices → Vietnamese.

## Cách dùng
Mở video YouTube, X, Xiaohongshu (www.xiaohongshu.com / www.rednote.com) hoặc Douyin (www.douyin.com) — không cần đăng nhập → extension tự thuyết minh. Popup: bật/tắt, ngôn ngữ đích, bộ dịch (AI / YouTube auto-translate miễn phí), giọng, tốc độ, âm lượng tiếng gốc, phụ đề dịch.

## Giọng RexAPF Voice (khuyến nghị)
Gọi `POST https://rexapf.com/v1/audio/speech` của 9router-mod với `model: "edge-tts/<giọng>"`. Đây là cùng engine giọng với tính năng “Trò chuyện” (`src/lib/speechSynthesis/voiceReplyTts.js`). Có giọng neural cho đủ 12 ngôn ngữ đích; danh sách giọng ghi sẵn trong `src/shared/rexapf-voices.ts`.
1. Tạo API key tại **rexapf.com → API Gateway → Khóa API** (`sk_9r_…`, tài khoản cần gói hoặc credit).
2. Cài đặt → **Giọng đọc → RexAPF Voice** → dán key → **Lưu** (Chrome hỏi quyền truy cập `rexapf.com`) → **Kiểm tra key**.
3. Có thể đổi **Máy chủ** sang instance khác (vd. `http://localhost:20128` khi chạy 9router-mod local).

Lỗi `401`/`402` (key sai, hết credit) → tạm dùng giọng Chrome. Lỗi `429`/`502` → tạm dừng rồi thử lại.

## Giọng VieNeu AI (tự nhập key)
1. Tạo API key tại [vieneu.io → Developer](https://www.vieneu.io/#/developer) (`vn_sk_…`, cần gói token đang hoạt động).
2. Cài đặt → **Giọng đọc → VieNeu AI** → dán key → **Lưu** (Chrome hỏi quyền truy cập `api.vieneu.io`).
3. Chọn giọng (mặc định **Ban Mai** — nữ, Bắc, tin tức), lọc theo miền/giới tính, **Nghe thử**, **Xem số dư token**. Popup cũng đổi được nguồn giọng và giọng.

Cách chạy: background gọi `POST /api/v1/audio/speech` (mp3 24 kHz, `speed: 1`) cho các câu trong ~35s tới, tối đa 3 yêu cầu song song;
audio lưu trong CacheStorage (khóa = giọng + nội dung, ≤4000 câu) nên xem lại/tua lại không tốn token. Offscreen document phát audio,
tăng tốc tại chỗ (`playbackRate`, giữ cao độ) dựa trên **thời lượng thật** để khớp lời thoại. Câu chưa có audio đúng lúc thì bỏ (không đọc trễ dồn).
Lỗi 401/403 (key sai, hết token, gói hết hạn) → tự chuyển giọng Chrome và báo trên badge; 429/503 → tạm dừng theo `Retry-After` rồi thử lại.

Chi phí ước tính: ~2,2 token/ký tự (engine v4), tối thiểu 50 ký tự/lần gọi → ~40k ký tự thoại/giờ ≈ 90–110k token/giờ video.
Lưu ý pháp lý: ToS VieNeu §5.1 cấm thương mại hóa/phân phối lại giọng thư viện khi chưa có văn bản đồng ý → bản hiện tại chỉ hỗ trợ khách **tự dùng key của mình**; muốn bán gói có giọng VieNeu qua server cần thỏa thuận với VieNeu (sonduong@vieneu.io).

## Cấu trúc

| Thư mục | Vai trò |
|---|---|
| `src/extension/page-hook.ts` | MAIN world: đọc danh sách phụ đề từ player, bắt URL/nội dung `timedtext` mà player tải (có PoToken) |
| `src/extension/x-hook.ts`, `xhs-hook.ts`, `douyin-hook.ts` | MAIN world X / Xiaohongshu / Douyin: bắt playlist HLS của X; đọc `__INITIAL_STATE__` + API feed của Xiaohongshu (phụ đề, luồng video); đọc aweme của Douyin từ API web, SSR (`__pace_f`) hoặc tự gọi API chi tiết |
| `src/shared/douyin.ts`, `dash.ts` | Đọc aweme Douyin (API snake_case / SSR camelCase); luồng audio DASH fMP4: đọc `sidx`, tải từng fragment qua Range |
| `src/shared/mp4.ts`, `mp4-fetch.ts` | Đọc bảng mẫu AAC trong MP4, tải riêng byte audio qua HTTP Range (multi-range), đóng khung ADTS để giải mã |
| `src/extension/content.ts` | Chọn track, dịch trước theo lô (nhìn trước 120s), lịch đọc, ducking âm lượng, xử lý tua/pause/quảng cáo/SPA |
| `src/extension/background.ts` | Gọi LLM hoặc server, đọc bằng `chrome.tts`; client VieNeu (tạo audio, cache, danh sách giọng, số dư) |
| `src/extension/offscreen/` | Phát/đo thời lượng audio VieNeu ngoài trang YouTube |
| `src/shared/*` | Gộp câu phụ đề, prompt dịch + parse, scheduler (tăng tốc đọc khi câu dài), storage/cache |
| `server/` | Backend thương mại: License key, hạn mức ký tự/tháng theo gói, cache bản dịch dùng chung, API admin |

## Backend (chế độ thương mại)

```bash
cp server/.env.example .env   # điền LLM_API_KEY, ADMIN_TOKEN
node --env-file=.env server/src/index.ts
node server/src/cli.ts create "Khách A" pro      # tạo license
node server/src/cli.ts list
```
Docker: `docker build -f server/Dockerfile -t vietsub-server . && docker run -p 8787:8787 -v vietsub:/data --env-file .env vietsub-server`

API: `POST /v1/translate`, `GET /v1/me` (Bearer license) · `GET|POST /admin/licenses`, `PATCH /admin/licenses/:id` (Bearer ADMIN_TOKEN).
Gói (`server/src/db.ts`): free 60k, pro 3M, business 20M ký tự nguồn/tháng.

Trong extension: Cài đặt → **Tài khoản VietSub (License)** → nhập URL server + key.

## Kiểm thử
```bash
npm test        # unit: gộp phụ đề, prompt/parse LLM, scheduler, server (license/quota/cache)
npm run e2e     # nạp extension thật vào Chrome, YouTube giả lập (có PoToken) + LLM giả
TTS=vieneu npm run e2e   # như trên với VieNeu giả lập: tạo/phát audio, không gọi trùng, key sai → giọng Chrome
TTS=rexapf npm run e2e   # như trên với máy chủ RexAPF giả lập (edge-tts)
npm run e2e:x   # X giả lập: phụ đề tự động + nhận dạng giọng nói
npm run e2e:xhs   # rednote.com THẬT (mạng), LLM/STT giả lập: phụ đề SRT + nhận dạng giọng nói
npm run e2e:douyin  # douyin.com THẬT: trang /video/<id>, popup ?modal_id=, bấm thẻ trên lưới; mở lại dùng bản đã lưu
```

## Giới hạn hiện tại / hướng tiếp
- YouTube cần video **có phụ đề** (thủ công hoặc tự động).
- X: video có phụ đề tự động → dùng luôn; video **không phụ đề** → nhận dạng giọng nói qua RexAPF (`POST /v1/audio/transcriptions`, SenseVoice, miễn phí 120 phút/ngày, cần API key RexAPF). Audio lấy từ luồng HLS audio-only của X (bitrate thấp nhất), giải mã bằng `OfflineAudioContext` về 16 kHz mono, chia đoạn ~30 s đầu rồi ~90 s (cắt ở chỗ lặng, ≤ 120 s), gửi tuần tự, chỉ nhận dạng trước vị trí xem ~150 s; bản nhận dạng được lưu cho lần xem sau (`src/shared/stt.ts`).
- Xiaohongshu: video có phụ đề (SRT bản gốc, thường kèm zh/en) → dịch và đọc; video **không phụ đề** → nhận dạng giọng nói như X. Audio lấy từ file MP4 progressive: đọc `moov`, chỉ tải byte AAC qua multi-range trên `sns-video-bd.xhscdn.com` (~1,6 MB cho 100 s thay vì cả file); CDN không hỗ trợ thì tải một khoảng liền. Link phụ đề/video có chữ ký hết hạn → tải lại trang nếu lỗi.
- Douyin: không có phụ đề cho khách → luôn nhận dạng giọng nói (cần bật “Nhận dạng giọng nói”). Audio lấy từ **luồng audio DASH riêng** (bitrate thấp nhất, ~50 kbps): đọc `sidx` trong vài KB đầu rồi chỉ tải các fragment cần qua Range (~0,4 MB/phút, không tải video); không có luồng riêng thì dùng MP4 progressive như Xiaohongshu. Hỗ trợ trang `/video/<id>`, popup `?modal_id=` trên lưới/feed và đổi video kiểu SPA. Video live / ảnh bị bỏ qua.
- YouTube đổi cơ chế phụ đề (PoToken) thường xuyên → page-hook dùng chính request của player; cần theo dõi khi YouTube cập nhật.
- Giọng Chrome miễn phí phụ thuộc hệ điều hành; giọng VieNeu cần key riêng của khách (chưa có proxy VieNeu ở server).
- Trước khi lên Chrome Web Store: chính sách quyền riêng tư, trang thanh toán (gắn license), tên/thương hiệu không dùng chữ "YouTube".
