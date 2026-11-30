'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startApp, ALICE, BOB } = require('./helpers');

const post = (base, headers, p, body) => fetch(base + p, { method: 'POST', headers, body: JSON.stringify(body) });
const msgs = [{ role: 'user', content: 'chào' }];
const chat = (base, headers, extra = {}) => post(base, headers, '/v1/chat/completions', { model: 'any/model-a', messages: msgs, ...extra });

test('xác thực: không token / token sai -> 401; token đúng -> /v1/models', async (t) => {
  const a = await startApp(); t.after(a.close);
  assert.equal((await fetch(a.base + '/v1/models')).status, 401);
  assert.equal((await fetch(a.base + '/v1/models', { headers: { Authorization: 'Bearer sai' } })).status, 401);
  const r = await fetch(a.base + '/v1/models', { headers: ALICE });
  const j = await r.json();
  assert.deepEqual(j.data.map((m) => m.id), ['any/model-a', 'free/unpriced', 'other/model-b']);
  assert.deepEqual(j.data[0].pricing_per_1m_tokens, { input: 1, output: 2 });
  assert.equal(j.data[1].pricing_per_1m_tokens, null);
  assert.equal((await fetch(a.base + '/v1/models', { headers: { 'x-api-key': 'tok-alice-0123456789abcdef' } })).status, 200);
});

test('khoá IP sau 20 lần sai token', async (t) => {
  const a = await startApp(); t.after(a.close);
  for (let i = 0; i < 20; i++) await fetch(a.base + '/v1/models', { headers: { Authorization: 'Bearer sai' } });
  assert.equal((await fetch(a.base + '/v1/models', { headers: ALICE })).status, 429);
});

test('sync: trả JSON kiểu OpenAI, có usage + cost; key provider không lộ', async (t) => {
  const a = await startApp(); t.after(a.close);
  const r = await chat(a.base, ALICE);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.object, 'chat.completion');
  assert.equal(j.choices[0].message.content, 'Xin chào thế giới');
  assert.equal(j.usage.prompt_tokens, 100); assert.equal(j.usage.total_tokens, 150); assert.equal(j.usage.cost, 0.0123);
  assert.equal(a.upstream.seen[0].auth, 'Bearer sk-test');
  assert.equal(a.upstream.seen[0].body.max_tokens, 100);
  assert.ok(!JSON.stringify(j).includes('sk-test'));
  assert.ok(Math.abs(a.usage.snapshot().spent - 0.0123) < 1e-9);
});

test('max_tokens của client bị chặn bởi trần server, nhỏ hơn thì giữ', async (t) => {
  const a = await startApp(); t.after(a.close);
  await (await chat(a.base, ALICE, { max_tokens: 9999 })).json();
  await (await chat(a.base, ALICE, { max_tokens: 10 })).json();
  assert.deepEqual(a.upstream.seen.map((s) => s.body.max_tokens), [100, 10]);
});

test('stream: SSE đúng định dạng OpenAI, kết thúc [DONE]', async (t) => {
  const a = await startApp({ upstream: { delayMs: 40 } }); t.after(a.close);
  const r = await chat(a.base, ALICE, { stream: true });
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  assert.equal(r.headers.get('x-accel-buffering'), 'no');
  const txt = await r.text();
  assert.ok(txt.trimEnd().endsWith('data: [DONE]'));
  const evs = txt.split('\n\n').map((b) => b.split('\n').find((l) => l.startsWith('data:'))).filter((l) => l && !l.includes('[DONE]')).map((l) => JSON.parse(l.slice(5)));
  assert.equal(evs.map((e) => e.choices[0].delta.content || '').join(''), 'Xin chào thế giới');
  assert.equal(evs.at(-1).choices[0].finish_reason, 'stop');
  assert.equal(evs.at(-1).usage.cost, 0.0123);
});

test('async + polling theo offset (cho proxy hay cắt kết nối)', async (t) => {
  const a = await startApp({ upstream: { delayMs: 50 } }); t.after(a.close);
  const r = await chat(a.base, ALICE, { async: true });
  assert.equal(r.status, 202);
  const { id } = await r.json();
  let text = '', off = 0, last;
  for (let i = 0; i < 100; i++) {
    last = await (await fetch(`${a.base}/v1/jobs/${id}?offset=${off}`, { headers: ALICE })).json();
    text += last.text; off = last.offset;
    if (last.status !== 'running') break;
    await new Promise((x) => setTimeout(x, 30));
  }
  assert.equal(text, 'Xin chào thế giới'); assert.equal(last.status, 'done'); assert.equal(last.cost, 0.0123);
  assert.equal((await fetch(`${a.base}/v1/jobs/${id}`, { headers: BOB })).status, 404); // user khác không xem được
});

test('client ngắt kết nối -> job bị huỷ sớm (không chạy hết, không tốn thêm tiền)', async (t) => {
  const a = await startApp({ upstream: { delayMs: 400, chunks: ['a', 'b', 'c', 'd', 'e'] } }); t.after(a.close);
  const ac = new AbortController();
  const r = await fetch(a.base + '/v1/chat/completions', { method: 'POST', headers: ALICE, signal: ac.signal, body: JSON.stringify({ model: 'any/model-a', messages: msgs, stream: true }) });
  const rd = r.body.getReader();
  await rd.read();           // nhận byte đầu rồi ngắt
  ac.abort();
  await new Promise((x) => setTimeout(x, 700)); // chạy hết sẽ mất ~2000ms
  assert.ok(a.usage.snapshot().requests >= 1, 'job phải kết thúc sớm do bị huỷ');
});

test('validate: model lạ, input quá dài, tin cuối không phải user, content dạng ảnh', async (t) => {
  const a = await startApp(); t.after(a.close);
  const code = async (b) => (await post(a.base, ALICE, '/v1/chat/completions', b)).status;
  assert.equal(await code({ messages: msgs }), 400);
  assert.equal(await code({ model: 'bad model!;', messages: msgs }), 400);
  assert.equal(await code({ model: 'any/model-a', messages: [{ role: 'user', content: 'a'.repeat(1001) }] }), 413);
  assert.equal(await code({ model: 'any/model-a', messages: [{ role: 'assistant', content: 'a' }] }), 400);
  assert.equal(await code({ model: 'any/model-a', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: {} }] }] }), 400);
  assert.equal(await code({ model: 'any/model-a', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }), 200);
});

test('trần chi tiêu tháng: vượt trần -> 402', async (t) => {
  const a = await startApp({ cfg: { monthlyCapUsd: 0.01 } }); t.after(a.close);
  assert.equal((await chat(a.base, ALICE)).status, 200); // chi 0.0123 > 0.01
  const r = await chat(a.base, ALICE);
  assert.equal(r.status, 402);
  assert.equal((await r.json()).error.code, 'insufficient_quota');
});

test('rate limit theo từng user -> 429, user khác không bị ảnh hưởng', async (t) => {
  const a = await startApp({ cfg: { ratePerMin: 2 } }); t.after(a.close);
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await chat(a.base, ALICE)).status);
  assert.deepEqual(codes, [200, 200, 429]);
  assert.equal((await chat(a.base, BOB)).status, 200);
});

test('lỗi upstream -> 502 có thông điệp, không lộ key', async (t) => {
  const a = await startApp({ upstream: { status: 500 } }); t.after(a.close);
  const r = await chat(a.base, ALICE);
  assert.equal(r.status, 502);
  const j = await r.json();
  assert.match(j.error.message, /500/);
  assert.ok(!JSON.stringify(j).includes('sk-test'));
});

test('diag: không cần token; không phục vụ file ngoài danh sách', async (t) => {
  const a = await startApp(); t.after(a.close);
  assert.equal((await fetch(a.base + '/api/diag/ping')).status, 200);
  assert.equal((await fetch(a.base + '/diag.html')).status, 200);
  assert.match(await (await fetch(a.base + '/api/diag/sse?n=1')).text(), /"i":1/);
  assert.equal((await fetch(a.base + '/server.js')).status, 404);
  assert.equal((await fetch(a.base + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(a.base + '/healthz')).status, 200);
});

test('không hard-code model: model bất kỳ được chuyển nguyên văn lên provider', async (t) => {
  const a = await startApp(); t.after(a.close);
  for (const id of ['anthropic/claude-whatever-9', 'gpt-x:free', 'vendor/model@2025+beta']) {
    assert.equal((await post(a.base, ALICE, '/v1/chat/completions', { model: id, messages: msgs })).status, 200);
  }
  assert.deepEqual(a.upstream.seen.map((s) => s.body.model), ['anthropic/claude-whatever-9', 'gpt-x:free', 'vendor/model@2025+beta']);
});

test('MODEL_ALLOW (tuỳ chọn): chỉ cho model khớp tiền tố; /v1/models cũng lọc', async (t) => {
  const a = await startApp({ cfg: { modelAllow: ['any/*', 'exact/one'] } }); t.after(a.close);
  assert.equal((await post(a.base, ALICE, '/v1/chat/completions', { model: 'any/zzz', messages: msgs })).status, 200);
  assert.equal((await post(a.base, ALICE, '/v1/chat/completions', { model: 'other/model-b', messages: msgs })).status, 403);
  const j = await (await fetch(a.base + '/v1/models', { headers: ALICE })).json();
  assert.deepEqual(j.data.map((m) => m.id), ['any/model-a']);
});

test('tham số sampling được chuyển tiếp; tham số lạ thì không', async (t) => {
  const a = await startApp(); t.after(a.close);
  await (await chat(a.base, ALICE, { temperature: 0.2, top_p: 0.9, stop: ['x'], tools: [{}], foo: 1 })).json();
  const b = a.upstream.seen[0].body;
  assert.equal(b.temperature, 0.2); assert.equal(b.top_p, 0.9); assert.deepEqual(b.stop, ['x']);
  assert.equal(b.tools, undefined); assert.equal(b.foo, undefined);
});

test('cost: provider không báo -> tính theo giá công bố; model không có giá -> null và không cộng vào trần', async (t) => {
  const a = await startApp({ upstream: { withCost: false } }); t.after(a.close);
  // any/model-a: $1/$2 per 1M; 100 in + 50 out => 0.0002
  const j1 = await (await post(a.base, ALICE, '/v1/chat/completions', { model: 'any/model-a', messages: msgs })).json();
  assert.ok(Math.abs(j1.usage.cost - 0.0002) < 1e-9);
  const j2 = await (await post(a.base, ALICE, '/v1/chat/completions', { model: 'free/unpriced', messages: msgs })).json();
  assert.equal(j2.usage.cost, null);
  const snap = a.usage.snapshot();
  assert.equal(snap.unpriced, 1);
  assert.ok(Math.abs(snap.spent - 0.0002) < 1e-9);
});
