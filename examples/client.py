"""Chạy trên MÁY USER. Dùng thẳng SDK openai (pip install openai) - chỉ đổi base_url.
   GW_URL=https://your-domain.example GW_TOKEN=xxxx GW_MODEL=<model-id> python client.py
"""
import os
from openai import OpenAI

MODEL = os.environ["GW_MODEL"]  # model do bạn chọn, xem client.models.list()
client = OpenAI(base_url=os.environ["GW_URL"].rstrip("/") + "/v1", api_key=os.environ["GW_TOKEN"])

# 1) Gọi thường (nhận 1 lần khi xong) - ổn định nhất qua proxy
r = client.chat.completions.create(model=MODEL,
                                   messages=[{"role": "user", "content": "Xin chào"}])
print(r.choices[0].message.content, "| cost:", getattr(r.usage, "cost", r.usage))

# 2) Stream (nếu proxy không buffer; nếu bị treo -> dùng cách 1 hoặc client_async.mjs)
for ch in client.chat.completions.create(model=MODEL, stream=True,
                                         messages=[{"role": "user", "content": "Đếm 1 đến 5"}]):
    if ch.choices and ch.choices[0].delta.content:
        print(ch.choices[0].delta.content, end="", flush=True)
print()
