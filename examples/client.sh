#!/usr/bin/env bash
# Chạy trên MÁY USER. Cần: curl, jq. Đặt GW_URL và GW_TOKEN rồi chạy.
#   GW_URL=https://your-domain.example GW_TOKEN=xxxx ./client.sh "Câu hỏi" [model]
set -euo pipefail
: "${GW_URL:?đặt GW_URL}"; : "${GW_TOKEN:?đặt GW_TOKEN}"
PROMPT="${1:?cần câu hỏi}"; MODEL="${2:-openai/gpt-5-mini}"
BODY=$(jq -n --arg m "$MODEL" --arg p "$PROMPT" '{model:$m,messages:[{role:"user",content:$p}]}')
curl -sS --fail-with-body "$GW_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GW_TOKEN" -H 'Content-Type: application/json' \
  -d "$BODY" | jq -r '.choices[0].message.content, "\n— cost: $\(.usage.cost)"'
