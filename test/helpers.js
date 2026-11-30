'use strict';
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../server');
const { parseTokens } = require('../lib/auth');

// Upstream giả lập tương thích OpenAI (SSE) để test không tốn tiền, không cần mạng.
function startMockUpstream({ chunks = ['Xin ', 'chào ', 'thế giới'], delayMs = 20, status = 200 } = {}) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', async () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b || '{}') });
      if (status !== 200) { res.writeHead(status); return res.end('{"error":"boom"}'); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': OPENROUTER PROCESSING\n\n');
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, delayMs));
      }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.0123 } })}\n\n`);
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
    monthlyCapUsd: 5, maxOutputTokens: 100, maxInputChars: 1000, ratePerMin: 50, trustProxy: false, dataDir, publicDir: path.join(__dirname, '..', 'public'), warnings: [], ...(over.cfg || {}),
  };
  const models = [{ id: 'test/model', label: 'Test', group: 'T', in: 1, out: 2 }];
  const { server, usage } = createApp(cfg, models, { logger: () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => { server.close(); server.closeAllConnections(); upstream.srv.close(); upstream.srv.closeAllConnections(); };
  return { base, upstream, usage, close, cfg };
}

const ALICE = { Authorization: 'Bearer tok-alice-0123456789abcdef', 'Content-Type': 'application/json' };
const BOB = { Authorization: 'Bearer tok-bob-0123456789abcdefgh', 'Content-Type': 'application/json' };

module.exports = { startApp, ALICE, BOB };
