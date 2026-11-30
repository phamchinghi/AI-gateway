#!/usr/bin/env bash
# Chạy trên MÁY USER. Cần: curl, jq. Model do bạn chọn (xem: curl $GW_URL/v1/models -H "Authorization: Bearer $GW_TOKEN").
#   GW_URL=https://your-domain.example GW_TOKEN=xxxx ./client.sh "Câu hỏi" <model-id>
set -euo pipefail
: "${GW_URL:?đặt GW_URL}"; : "${GW_TOKEN:?đặt GW_TOKEN}"
PROMPT="${1:?cần câu hỏi}"; MODEL="${2:-${GW_MODEL:?truyền model-id làm tham số 2 hoặc đặt GW_MODEL}}"
BODY=$(jq -n --arg m "$MODEL" --arg p "$PROMPT" '{model:$m,messages:[{role:"user",content:$p}]}')
curl -sS --fail-with-body "$GW_URL/v1/chat/completions" \
  -H "Authorization: Bearer $GW_TOKEN" -H 'Content-Type: application/json' \
  -d "$BODY" | jq -r '.choices[0].message.content, "\n— cost: $\(.usage.cost)"'
