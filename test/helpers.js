'use strict';
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../server');
const { parseTokens } = require('../lib/auth');

// Upstream giả lập tương thích OpenAI (SSE) để test không tốn tiền, không cần mạng.
function startMockUpstream({ chunks = ['Xin ', 'chào ', 'thế giới'], delayMs = 20, status = 200, withCost = true } = {}) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', async () => {
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [
          { id: 'any/model-a', name: 'A', context_length: 1000, pricing: { prompt: '0.000001', completion: '0.000002' } },
          { id: 'free/unpriced' },
          { id: 'other/model-b', pricing: { prompt: '0.000003', completion: '0.000015' } },
        ] }));
      }
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') });
      if (status !== 200) { res.writeHead(status); return res.end('{"error":"boom"}'); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': OPENROUTER PROCESSING\n\n');
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, delayMs));
      }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 50, ...(withCost ? { cost: 0.0123 } : {}) } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/v1` })));
}

async function startApp(over = {}) {
  const upstream = await startMockUpstream(over.upstream);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-'));
  const cfg = {
    port: 0, tokens: parseTokens('alice:tok-alice-0123456789abcdef,bob:tok-bob-0123456789abcdefgh'), apiKey: 'sk-test', baseUrl: upstream.url,
    monthlyCapUsd: 5, maxOutputTokens: 100, maxInputChars: 1000, ratePerMin: 50, modelAllow: [], trustProxy: false, dataDir, publicDir: path.join(__dirname, '..', 'public'), warnings: [], ...(over.cfg || {}),
  };
  const { server, usage } = createApp(cfg, { logger: () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => { server.close(); server.closeAllConnections(); upstream.srv.close(); upstream.srv.closeAllConnections(); };
  return { base, upstream, usage, close, cfg };
}

const ALICE = { Authorization: 'Bearer tok-alice-0123456789abcdef', 'Content-Type': 'application/json' };
const BOB = { Authorization: 'Bearer tok-bob-0123456789abcdefgh', 'Content-Type': 'application/json' };

module.exports = { startApp, ALICE, BOB };
