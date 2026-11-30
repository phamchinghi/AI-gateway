// Chạy trên MÁY USER (Node >= 18). Dành cho proxy hay CẮT kết nối dài / buffer SSE:
// gửi job rồi poll theo offset - mỗi request đều ngắn, không chạm idle timeout.
//   GW_URL=https://your-domain.example GW_TOKEN=xxxx node client_async.mjs "Câu hỏi" <model-id>
const base = process.env.GW_URL.replace(/\/$/, '');
const H = { Authorization: `Bearer ${process.env.GW_TOKEN}`, 'Content-Type': 'application/json' };
const [prompt = 'Xin chào', model = process.env.GW_MODEL] = process.argv.slice(2);
if (!model) throw new Error('Truyền model-id làm tham số 2 hoặc đặt GW_MODEL');

const start = await fetch(`${base}/v1/chat/completions`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ model, async: true, messages: [{ role: 'user', content: prompt }] }),
});
if (!start.ok) throw new Error(`${start.status} ${await start.text()}`);
const { id } = await start.json();

let offset = 0;
for (;;) {
  const r = await fetch(`${base}/v1/jobs/${id}?offset=${offset}`, { headers: H });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  const j = await r.json();
  process.stdout.write(j.text); offset = j.offset;
  if (j.status !== 'running') {
    if (j.error) console.error('\nLỗi:', j.error); else console.error(`\n— cost: $${j.cost}`);
    break;
  }
  await new Promise((s) => setTimeout(s, 700));
}
