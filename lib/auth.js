'use strict';
const crypto = require('crypto');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

// API_TOKENS="alice:tok1,bob:tok2"  hoặc  "tok1,tok2" (tên tự đặt user1, user2…)
function parseTokens(str) {
  const out = [];
  String(str || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((e, i) => {
    const k = e.indexOf(':');
    const name = k > 0 ? e.slice(0, k) : `user${i + 1}`;
    const token = k > 0 ? e.slice(k + 1) : e;
    out.push({ name, hash: sha(token), weak: token.length < 24 });
  });
  return out;
}

// Duyệt hết danh sách (không thoát sớm) + so sánh thời gian hằng số.
function checkToken(list, given) {
  const h = sha(given || '');
  let found = null;
  for (const t of list) if (crypto.timingSafeEqual(h, t.hash)) found = t.name;
  return found;
}

function bearer(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return m ? m[1].trim() : (req.headers['x-api-key'] || '').toString().trim();
}

module.exports = { parseTokens, checkToken, bearer };
