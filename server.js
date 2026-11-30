'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadDotEnv, load } = require('./lib/config');
const { ModelCatalog } = require('./lib/catalog');
const auth = require('./lib/auth');
const { RateLimiter } = require('./lib/ratelimit');
const { UsageTracker } = require('./lib/usage');
const { JobManager } = require('./lib/jobs');

const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const DIAG_CSP = "default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'";
const BODY_LIMIT = 1024 * 1024;
const DIAG_FILES = { '/diag.html': 'text/html; charset=utf-8', '/diag.js': 'text/javascript; charset=utf-8', '/diag.css': 'text/css; charset=utf-8' };

function createApp(cfg, { logger, catalog: injected } = {}) {
  const log = logger || ((ev, f) => console.log(JSON.stringify({ t: new Date().toISOString(), ev, ...f })));
  const catalog = injected || new ModelCatalog(cfg, log);
  const usage = new UsageTracker(cfg.dataDir, cfg.monthlyCapUsd);
  const jobs = new JobManager({ cfg, usage, log });
  const chatLimiter = new RateLimiter(cfg.ratePerMin, 60000);
  const badAuth = new RateLimiter(20, 15 * 60000);
  const diagLimiter = new RateLimiter(6, 60000);
  const sweeper = setInterval(() => { chatLimiter.sweep(); badAuth.sweep(); diagLimiter.sweep(); }, 60000);
  sweeper.unref();

  const clientIp = (req) => {
    if (cfg.trustProxy) {
      const x = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (x) return x;
    }
    return req.socket.remoteAddress || '?';
  };

  const apiErr = (message, type, code) => ({ error: { message, type, code: code || type } });
  function send(res, status, obj, extra = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC, ...extra });
    res.end(JSON.stringify(obj));
  }
  const fail = (res, status, message, type, extra) => send(res, status, apiErr(message, type), extra);

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > BODY_LIMIT) { reject(Object.assign(new Error('Body quá lớn'), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
        catch { reject(Object.assign(new Error('JSON không hợp lệ'), { status: 400 })); }
      });
      req.on('error', reject);
    });
  }

  // content có thể là chuỗi hoặc mảng [{type:'text',text}] (kiểu OpenAI)
  function normalizeContent(c) {
    if (typeof c === 'string') return c;
    if (Array.isArray(c) && c.every((p) => p && p.type === 'text' && typeof p.text === 'string')) return c.map((p) => p.text).join('\n');
    return null;
  }

  function authenticate(req, res) {
    const ip = clientIp(req);
    const wait = badAuth.blocked(ip);
    if (wait) { fail(res, 429, `Sai token quá nhiều lần, thử lại sau ${wait}s`, 'rate_limit'); return null; }
    const name = auth.checkToken(cfg.tokens, auth.bearer(req));
    if (!name) {
      badAuth.take(ip);
      log('auth_fail', { ip });
      fail(res, 401, 'Token không hợp lệ', 'invalid_api_key');
      return null;
    }
    return name;
  }

  // ---------- Chat ----------
  const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@+\/-]{0,127}$/;
  const EXTRA_KEYS = ['temperature', 'top_p', 'stop', 'presence_penalty', 'frequency_penalty', 'seed'];
  const allowed = (id) => !cfg.modelAllow.length || cfg.modelAllow.some((p) => (p.endsWith('*') ? id.startsWith(p.slice(0, -1)) : id === p));

  function validateChat(body) {
    if (typeof body.model !== 'string' || !body.model) return { err: [400, 'Thiếu "model". Xem GET /v1/models', 'invalid_request'] };
    if (!MODEL_RE.test(body.model)) return { err: [400, 'Tên model không hợp lệ', 'model_not_found'] };
    if (!allowed(body.model)) return { err: [403, 'Model không nằm trong danh sách cho phép (MODEL_ALLOW)', 'model_not_allowed'] };
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    if (!msgs.length || msgs.length > 500) return { err: [400, 'messages không hợp lệ', 'invalid_request'] };
    const clean = []; let chars = 0;
    for (const m of msgs) {
      const role = m && m.role === 'developer' ? 'system' : m && m.role;
      const content = m && normalizeContent(m.content);
      if (!['user', 'assistant', 'system'].includes(role) || content === null) {
        return { err: [400, 'Chỉ hỗ trợ message văn bản (role user/assistant/system)', 'invalid_request'] };
      }
      chars += content.length; clean.push({ role, content });
    }
    if (clean[clean.length - 1].role !== 'user') return { err: [400, 'Tin cuối phải là của user', 'invalid_request'] };
    if (chars > cfg.maxInputChars) return { err: [413, `Input quá dài (${chars} > ${cfg.maxInputChars} ký tự)`, 'context_length_exceeded'] };
    const maxTokens = Math.min(cfg.maxOutputTokens, parseInt(body.max_tokens ?? body.max_completion_tokens, 10) || cfg.maxOutputTokens);
    const extra = {};
    for (const k of EXTRA_KEYS) if (body[k] !== undefined && body[k] !== null) extra[k] = body[k];
    return { modelId: body.model, clean, maxTokens, chars, extra };
  }

  const onDone = (job, fn) => {
    if (job.done) return fn();
    const l = () => { if (job.done) { job.listeners.delete(l); fn(); } };
    job.listeners.add(l);
  };

  async function chatCompletions(req, res, owner, url) {
    const lim = chatLimiter.take(owner);
    if (!lim.ok) return fail(res, 429, `Quá nhiều request, thử lại sau ${lim.retryAfterSec}s`, 'rate_limit', { 'Retry-After': String(lim.retryAfterSec) });
    if (usage.overCap()) return fail(res, 402, `Đã đạt trần chi tiêu tháng ($${cfg.monthlyCapUsd}).`, 'insufficient_quota');
    if (jobs.activeCount(owner) >= 4) return fail(res, 429, 'Đang có 4 request chạy cùng lúc, hãy đợi.', 'rate_limit');
    const body = await readJson(req);
    const v = validateChat(body);
    if (v.err) return fail(res, ...v.err);
    const isAsync = url.searchParams.get('async') === '1' || body.async === true;
    const model = await catalog.price(v.modelId);
    const job = jobs.create({ sid: owner, model, messages: v.clean, maxTokens: v.maxTokens, extra: v.extra });
    log('chat_start', { id: job.id, user: owner, model: model.id, priced: model.known, chars: v.chars, mode: isAsync ? 'async' : body.stream ? 'stream' : 'sync' });
    const cid = `chatcmpl-${job.id}`, created = Math.floor(Date.now() / 1000);

    if (isAsync) return send(res, 202, { id: job.id, status: 'running', poll: `/v1/jobs/${job.id}?offset=0` });

    // Client ngắt kết nối giữa chừng -> huỷ job để không tốn tiền.
    res.on('close', () => { if (!res.writableFinished) jobs.cancel(job); });

    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...SEC });
      res.write(`: ${' '.repeat(2048)}\n\n`); // ép proxy buffer nhỏ flush ngay
      const chunk = (delta, finish, extra) => res.write(`data: ${JSON.stringify({ id: cid, object: 'chat.completion.chunk', created, model: model.id, choices: [{ index: 0, delta, finish_reason: finish || null }], ...extra })}\n\n`);
      chunk({ role: 'assistant', content: '' });
      let off = 0;
      const hb = setInterval(() => res.write(': ping\n\n'), 10000);
      const flush = () => {
        if (job.text.length > off) { chunk({ content: job.text.slice(off) }); off = job.text.length; }
        if (job.done) {
          clearInterval(hb); job.listeners.delete(flush);
          if (job.error && job.error !== 'Đã dừng') res.write(`data: ${JSON.stringify(apiErr(job.error, 'upstream_error'))}\n\n`);
          else chunk({}, 'stop', { usage: { ...job.usage, cost: job.cost } });
          res.end('data: [DONE]\n\n');
        }
      };
      job.listeners.add(flush);
      res.on('close', () => { clearInterval(hb); job.listeners.delete(flush); });
      return flush();
    }

    onDone(job, () => {
      if (res.writableEnded || res.destroyed) return;
      if (job.error && !job.text) return fail(res, 502, job.error, 'upstream_error');
      send(res, 200, {
        id: cid, object: 'chat.completion', created, model: model.id,
        choices: [{ index: 0, message: { role: 'assistant', content: job.text }, finish_reason: job.error ? 'length' : 'stop' }],
        usage: { prompt_tokens: job.usage.prompt_tokens, completion_tokens: job.usage.completion_tokens, total_tokens: job.usage.prompt_tokens + job.usage.completion_tokens, cost: job.cost },
      });
    });
  }

  function jobPoll(req, res, owner, id, url) {
    const job = jobs.get(id, owner);
    if (!job) return fail(res, 404, 'Không tìm thấy job', 'not_found');
    const off = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
    send(res, 200, {
      id: job.id, status: job.done ? (job.error ? 'error' : 'done') : 'running',
      text: job.text.slice(off), offset: job.text.length, error: job.error,
      usage: job.done ? job.usage : null, cost: job.done ? job.cost : null,
    });
  }

  // ---------- Chẩn đoán mạng (không cần token, không gọi AI) ----------
  function diagGuard(req, res) {
    if (!diagLimiter.take(clientIp(req)).ok) { fail(res, 429, 'Chậm lại một chút', 'rate_limit'); return false; }
    return true;
  }
  function diagSse(req, res, url) {
    if (!diagGuard(req, res)) return;
    const n = Math.min(30, Math.max(1, parseInt(url.searchParams.get('n') || '10', 10) || 10));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', ...SEC });
    if (url.searchParams.get('pad') !== '0') res.write(`: ${' '.repeat(2048)}\n\n`);
    let i = 0;
    const iv = setInterval(() => {
      i++; res.write(`data: ${JSON.stringify({ i, ts: Date.now() })}\n\n`);
      if (i >= n) { clearInterval(iv); res.end(); }
    }, 1000);
    res.on('close', () => clearInterval(iv));
  }
  function diagHold(req, res, url) {
    if (!diagGuard(req, res)) return;
    const s = Math.min(120, Math.max(1, parseInt(url.searchParams.get('s') || '30', 10) || 30));
    const tm = setTimeout(() => send(res, 200, { held: s, ts: Date.now() }), s * 1000);
    res.on('close', () => clearTimeout(tm));
  }
  function serveDiag(req, res, p) {
    fs.readFile(path.join(cfg.publicDir, p), (err, data) => {
      if (err) return fail(res, 404, 'Not found', 'not_found');
      res.writeHead(200, { 'Content-Type': DIAG_FILES[p], 'Cache-Control': 'no-cache', 'Content-Security-Policy': DIAG_CSP, ...SEC });
      res.end(data);
    });
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (p === '/healthz') return send(res, 200, { ok: true });
      if (p === '/api/diag/ping') return send(res, 200, { ts: Date.now() });
      if (p === '/api/diag/sse' && req.method === 'GET') return diagSse(req, res, url);
      if (p === '/api/diag/hold' && req.method === 'GET') return diagHold(req, res, url);
      if (DIAG_FILES[p] && req.method === 'GET') return serveDiag(req, res, p);
      if (p.startsWith('/v1/')) {
        const owner = authenticate(req, res);
        if (!owner) return;
        if (p === '/v1/models' && req.method === 'GET') {
          const list = (await catalog.list()).filter((m) => allowed(m.id));
          return send(res, 200, { object: 'list', data: list.map((m) => ({ id: m.id, object: 'model', name: m.name, context_length: m.context_length, pricing_per_1m_tokens: m.in === null ? null : { input: m.in, output: m.out } })) });
        }
        if (p === '/v1/usage' && req.method === 'GET') return send(res, 200, usage.snapshot());
        if (p === '/v1/chat/completions' && req.method === 'POST') return await chatCompletions(req, res, owner, url);
        const m = p.match(/^\/v1\/jobs\/([a-f0-9]+)$/);
        if (m && req.method === 'GET') return jobPoll(req, res, owner, m[1], url);
        if (m && req.method === 'DELETE') {
          const job = jobs.get(m[1], owner);
          if (!job) return fail(res, 404, 'Không tìm thấy job', 'not_found');
          jobs.cancel(job); return send(res, 200, { ok: true });
        }
      }
      fail(res, 404, 'Not found', 'not_found');
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) log('error', { path: p, msg: e.message });
      if (!res.headersSent) fail(res, status, status === 500 ? 'Lỗi server' : e.message, status === 500 ? 'server_error' : 'invalid_request');
      else res.end();
    }
  }

  const server = http.createServer(handler);
  server.requestTimeout = 0; server.headersTimeout = 20000; server.keepAliveTimeout = 65000;
  server.on('close', () => { clearInterval(sweeper); clearInterval(jobs.timer); });
  return { server, usage, jobs, catalog };
}

module.exports = { createApp };

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '.env'));
  const cfg = load();
  const { server } = createApp(cfg);
  server.listen(cfg.port, () => {
    console.log(JSON.stringify({ t: new Date().toISOString(), ev: 'listening', port: cfg.port, users: cfg.tokens.length, capUsd: cfg.monthlyCapUsd }));
    for (const w of cfg.warnings) console.warn('CẢNH BÁO:', w);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
