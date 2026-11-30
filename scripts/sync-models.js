'use strict';
// Cập nhật giá trong models.json từ danh sách công khai của OpenRouter.
// Chạy: npm run sync-models           (xem chênh lệch)
//       npm run sync-models -- --write (ghi đè models.json)
//       npm run sync-models -- --search sonnet  (liệt kê slug để thêm model)
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'models.json');

(async () => {
  const args = process.argv.slice(2);
  const r = await fetch('https://openrouter.ai/api/v1/models');
  if (!r.ok) throw new Error(`OpenRouter trả ${r.status}`);
  const remote = new Map((await r.json()).data.map((m) => [m.id, m]));
  const q = args.indexOf('--search');
  if (q >= 0) {
    const term = (args[q + 1] || '').toLowerCase();
    for (const [id, m] of remote) if (id.includes(term)) console.log(id.padEnd(48), (m.pricing.prompt * 1e6).toFixed(3), '/', (m.pricing.completion * 1e6).toFixed(3));
    return;
  }
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const m of cfg.models) {
    const rm = remote.get(m.id);
    if (!rm) { console.log(`✗ ${m.id}: KHÔNG tồn tại trên OpenRouter (sai slug?)`); continue; }
    const pin = +(rm.pricing.prompt * 1e6).toFixed(4), pout = +(rm.pricing.completion * 1e6).toFixed(4);
    const changed = pin !== m.in || pout !== m.out;
    console.log(`${changed ? '~' : '✓'} ${m.id}: ${m.in}/${m.out} -> ${pin}/${pout}`);
    m.in = pin; m.out = pout;
  }
  if (args.includes('--write')) { fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n'); console.log('Đã ghi models.json'); }
  else console.log('(chưa ghi; thêm --write để lưu)');
})().catch((e) => { console.error(e.message); process.exit(1); });
