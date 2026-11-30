'use strict';
const fs = require('fs');
const path = require('path');

const monthKey = (d = new Date()) => d.toISOString().slice(0, 7);

function costUsd(model, inTok, outTok) {
  return (inTok * model.in + outTok * model.out) / 1e6;
}

// Theo dõi chi tiêu theo tháng, lưu file JSON (ghi nguyên tử).
class UsageTracker {
  constructor(dataDir, capUsd) {
    this.file = path.join(dataDir, 'usage.json');
    this.cap = capUsd;
    fs.mkdirSync(dataDir, { recursive: true });
    try { this.state = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.state = null; }
    this._roll();
  }
  _roll() {
    const m = monthKey();
    if (!this.state || this.state.month !== m) this.state = { month: m, spent: 0, requests: 0, unpriced: 0, byModel: {} };
  }
  _save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, this.file);
  }
  snapshot() {
    this._roll();
    return { month: this.state.month, spent: +this.state.spent.toFixed(6), cap: this.cap, requests: this.state.requests, unpriced: this.state.unpriced || 0 };
  }
  overCap() { this._roll(); return this.state.spent >= this.cap; }
  record(modelId, usd) {
    this._roll();
    this.state.requests += 1;
    if (usd === null || usd === undefined) { this.state.unpriced = (this.state.unpriced || 0) + 1; this._save(); return; }
    this.state.spent += usd;
    this.state.byModel[modelId] = +(((this.state.byModel[modelId] || 0) + usd).toFixed(6));
    this._save();
  }
}

module.exports = { UsageTracker, costUsd };
