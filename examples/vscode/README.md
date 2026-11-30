# Dùng gateway trong VS Code

Gateway là API tương thích OpenAI, nên mọi extension hỗ trợ "OpenAI Compatible" đều dùng được.
Bạn **tự chọn model** trong extension; gateway chuyển nguyên văn lên provider.
Danh sách model hợp lệ: `GET https://<domain>/v1/models` (extension thường tự gọi để hiện dropdown).

## Cline / Roo Code
Settings → API Provider: **OpenAI Compatible**
- Base URL: `https://<domain>/v1`
- API Key: token của bạn
- Model ID: id model bạn chọn (vd lấy từ `/v1/models`)

## Continue
Dùng `continue.config.yaml` trong thư mục này (provider `openai` + `apiBase`).

## Lưu ý
- Chưa hỗ trợ: function/tool calling của API, ảnh, autocomplete kiểu FIM. Cline/Roo dùng định dạng lệnh bằng văn bản nên vẫn chạy; chế độ "agent" dựa trên tool calling của Continue/Copilot thì không.
- Extension code thường gửi ngữ cảnh lớn và xin nhiều token output: đã đặt mặc định `MAX_INPUT_CHARS=400000`, `MAX_OUTPUT_TOKENS=8192` (chỉnh trong `.env`). Chi phí tăng theo, hãy giữ `MONTHLY_CAP_USD` hợp lý.
- Extension khác (kể cả Copilot Chat với endpoint OpenAI tuỳ chỉnh): cách khai báo thay đổi theo phiên bản, hãy xem tài liệu của extension và dùng cùng Base URL + token.
