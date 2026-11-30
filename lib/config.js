'use strict';
const fs = require('fs');
const path = require('path');
const { parseTokens } = require('./auth');

// Nạp .env đơn giản (không cần thư viện). Biến môi trường thật luôn ưu tiên.
function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* không có .env thì bỏ qua */ }
}

function load(env = process.env) {
  const num = (k, d) => (env[k] !== undefined && env[k] !== '' && !isNaN(+env[k]) ? +env[k] : d);
  const bool = (k) => String(env[k] || '').toLowerCase() === 'true';
  const root = path.resolve(__dirname, '..');
  const cfg = {
    port: num('PORT', 3000),
    tokens: parseTokens(env.API_TOKENS),
    apiKey: env.PROVIDER_API_KEY || '',
    baseUrl: (env.PROVIDER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
    monthlyCapUsd: num('MONTHLY_CAP_USD', 20),
    maxOutputTokens: num('MAX_OUTPUT_TOKENS', 2000),
    maxInputChars: num('MAX_INPUT_CHARS', 60000),
    ratePerMin: num('RATE_LIMIT_PER_MIN', 20),
    trustProxy: bool('TRUST_PROXY'),
    dataDir: path.resolve(root, env.DATA_DIR || './data'),
    modelsFile: path.resolve(root, env.MODELS_FILE || './models.json'),
    publicDir: path.join(root, 'public'),
    warnings: [],
  };
  if (!cfg.tokens.length) throw new Error('Thiếu API_TOKENS (vd: API_TOKENS=alice:chuoi-ngau-nhien-dai)');
  if (!cfg.apiKey) cfg.warnings.push('Thiếu PROVIDER_API_KEY: các request chat sẽ lỗi.');
  for (const t of cfg.tokens) if (t.weak) cfg.warnings.push(`Token của "${t.name}" ngắn hơn 24 ký tự, nên dùng openssl rand -hex 24.`);
  return cfg;
}

function loadModels(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return j.models.map((m) => ({
    id: String(m.id), label: String(m.label || m.id), group: String(m.group || 'Khác'),
    in: Number(m.in) || 0, out: Number(m.out) || 0,
  }));
}

module.exports = { loadDotEnv, load, loadModels };
