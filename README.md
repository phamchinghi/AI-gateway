# AI Gateway (API, không giao diện)

Máy user (sau proxy) gọi **domain của bạn** bằng HTTP/SDK → server gọi AI provider → trả kết quả.
API **tương thích OpenAI**, nên mọi SDK/công cụ chỉ cần đổi `base_url` + `api_key`. Chỉ cần Node ≥ 20, không có thư viện ngoài.

## API
Xác thực: `Authorization: Bearer <token>` (hoặc header `x-api-key`).

| Endpoint | Mô tả |
|---|---|
| `POST /v1/chat/completions` | Gọi AI. `stream:false` (mặc định) trả JSON khi xong; `stream:true` trả SSE; `async:true` trả `202 {id}` |
| `GET /v1/jobs/{id}?offset=N` | Poll kết quả job async (chỉ nhận phần mới từ offset). `DELETE` để huỷ |
| `GET /v1/models` | Danh sách model + giá |
| `GET /v1/usage` | Chi tiêu tháng / trần |
| `GET /healthz`, `/diag.html`, `/api/diag/*` | Kiểm tra mạng, không cần token, không gọi AI |

Response có thêm `usage.cost` (USD). Lỗi dạng `{error:{message,type,code}}`: 401 token sai · 402 hết trần tháng · 429 rate limit · 502 provider lỗi.

## Chọn cách gọi theo môi trường proxy
1. **Mặc định, sync** (`stream:false`): đơn giản nhất. Rủi ro: proxy cắt kết nối chờ > ~60s.
2. **Stream**: có padding + heartbeat + `X-Accel-Buffering: no`. Rủi ro: proxy buffer nên không thấy chữ ra dần.
3. **Async + poll** (`examples/client_async.mjs`): mỗi request đều ngắn, chịu được cả proxy buffer lẫn idle timeout. Dùng khi 1–2 gặp lỗi.

Server tự **huỷ job** (ngừng tốn tiền) khi client ngắt kết nối ở chế độ sync/stream.

Ví dụ (máy user):
```bash
GW_URL=https://your-domain.example GW_TOKEN=xxx ./examples/client.sh "Xin chào" anthropic/claude-haiku-4.5
curl $GW_URL/v1/chat/completions -H "Authorization: Bearer $GW_TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"openai/gpt-5-mini","messages":[{"role":"user","content":"Xin chào"}]}'
```
Python: `examples/client.py` (SDK `openai`). Hiện chỉ hỗ trợ message văn bản (chưa có ảnh/tool calls).

## Thành phần
| File | Vai trò |
|---|---|
| `server.js` | HTTP server, routing, SSE, async jobs, chẩn đoán mạng |
| `lib/jobs.js` | Mỗi chat là 1 job nền gọi provider dạng stream, tính tiền |
| `lib/usage.js` | Chi tiêu theo tháng + **trần tháng** |
| `lib/auth.js`, `lib/ratelimit.js` | Token từng user, khoá IP sai token (20 lần/15 phút), rate limit/phút/user |
| `models.json` | Model cho phép + giá (USD/1M token); model ngoài danh sách bị từ chối |
| `Dockerfile`, `docker-compose.yml`, `deploy/Caddyfile` | Triển khai + HTTPS tự động |
| `test/` | 16 test với provider giả lập (không tốn tiền) |

## Cài đặt & chạy
```bash
cp .env.example .env     # điền API_TOKENS (openssl rand -hex 24) và PROVIDER_API_KEY
npm run sync-models      # kiểm tra slug + giá thật trên OpenRouter (thêm --write để lưu)
npm start
npm test
```

## Triển khai (VPS)
1. Trỏ A record của domain về IP server; sửa domain trong `deploy/Caddyfile`.
2. `docker compose up -d --build` (Caddy tự cấp HTTPS).
3. Từ **máy trong mạng proxy** chạy Phase 0 bên dưới.

## Phase 0 – kiểm tra proxy trước
Từ máy user: `curl -i https://<domain>/healthz`. Nếu không ra `{"ok":true}` thì domain đang bị proxy chặn (category/độ tuổi domain) → xin re-categorize hoặc đổi domain; code không giải quyết được.
Kiểm tra stream: `curl -N "https://<domain>/api/diag/sse?n=8"` (sự kiện đến đều mỗi giây = stream thật; đến dồn một lúc = bị buffer → dùng async).
Có trình duyệt thì mở `https://<domain>/diag.html` để đo thêm idle timeout 65 giây.

## Giới hạn hiện tại
- Trần chi tiêu tính chung cho mọi user (chưa có quota riêng từng người).
- Server không log nội dung prompt; job chỉ giữ 10 phút trong RAM.
- Gọi Anthropic trực tiếp (định dạng khác OpenAI) cần adapter riêng; OpenRouter có cả Claude lẫn GPT bằng 1 key. Chưa có endpoint kiểu `/v1/messages`.
