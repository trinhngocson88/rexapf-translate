# VietSub Thuyết minh — Chrome Extension

Nghe **thuyết minh** video YouTube sang ngôn ngữ bạn chọn (mặc định Tiếng Việt):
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
Mở video YouTube → extension tự thuyết minh. Popup: bật/tắt, ngôn ngữ đích, bộ dịch (AI / YouTube auto-translate miễn phí), giọng, tốc độ, âm lượng tiếng gốc, phụ đề dịch.

## Cấu trúc

| Thư mục | Vai trò |
|---|---|
| `src/extension/page-hook.ts` | MAIN world: đọc danh sách phụ đề từ player, bắt URL/nội dung `timedtext` mà player tải (có PoToken) |
| `src/extension/content.ts` | Chọn track, dịch trước theo lô (nhìn trước 120s), lịch đọc, ducking âm lượng, xử lý tua/pause/quảng cáo/SPA |
| `src/extension/background.ts` | Gọi LLM hoặc server, đọc bằng `chrome.tts` |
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
```

## Giới hạn hiện tại / hướng tiếp
- Cần video **có phụ đề** (thủ công hoặc tự động). Video không phụ đề/livestream → giai đoạn 2: `tabCapture` + STT.
- YouTube đổi cơ chế phụ đề (PoToken) thường xuyên → page-hook dùng chính request của player; cần theo dõi khi YouTube cập nhật.
- Giọng Chrome miễn phí phụ thuộc hệ điều hành; bản sau thêm TTS cloud (Google/Azure) qua server.
- Trước khi lên Chrome Web Store: chính sách quyền riêng tư, trang thanh toán (gắn license), tên/thương hiệu không dùng chữ "YouTube".
