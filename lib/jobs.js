'use strict';
const crypto = require('crypto');
const { costUsd } = require('./usage');

const JOB_TTL_MS = 10 * 60 * 1000;
const approxTokens = (s) => Math.ceil(String(s).length / 4);

// Mỗi request chat chạy thành 1 "job" nền trên server. Client có thể xem job qua
// SSE (stream) HOẶC polling theo offset -> sống sót qua proxy buffer / cắt kết nối.
class JobManager {
  constructor({ cfg, usage, log }) {
    this.cfg = cfg; this.usage = usage; this.log = log;
    this.jobs = new Map();
    this.timer = setInterval(() => this.sweep(), 60000);
    this.timer.unref();
  }

  activeCount(sid) {
    let n = 0;
    for (const j of this.jobs.values()) if (j.sid === sid && !j.done) n++;
    return n;
  }

  create({ sid, model, messages, maxTokens, extra }) {
    const job = {
      id: crypto.randomBytes(10).toString('hex'), sid, model, text: '', done: false,
      error: null, usage: null, cost: null, createdAt: Date.now(), doneAt: 0,
      listeners: new Set(), ac: new AbortController(),
    };
    this.jobs.set(job.id, job);
    this._run(job, messages, maxTokens, extra).catch((e) => this._finish(job, { error: e.message }));
    return job;
  }

  get(id, sid) {
    const j = this.jobs.get(id);
    return j && j.sid === sid ? j : null;
  }

  cancel(job) { job.ac.abort(); }

  _notify(job) { for (const fn of job.listeners) fn(); }

  _finish(job, { error } = {}) {
    if (job.done) return;
    job.done = true; job.doneAt = Date.now();
    if (error) job.error = error;
    // Tính tiền: ưu tiên số liệu từ provider, không có thì ước lượng.
    const u = job.usage || {};
    const inTok = u.prompt_tokens ?? job.inputEstimate ?? 0;
    const outTok = u.completion_tokens ?? approxTokens(job.text);
    job.usage = { prompt_tokens: inTok, completion_tokens: outTok };
    // Ưu tiên cost do provider báo; không có thì tính theo giá công bố; không biết giá -> null
    job.cost = typeof u.cost === 'number' ? u.cost : (job.model.known ? costUsd(job.model, inTok, outTok) : null);
    if (job.cost !== null || job.text) this.usage.record(job.model.id, job.cost);
    this.log('chat_done', { id: job.id, model: job.model.id, inTok, outTok, usd: job.cost === null ? null : +job.cost.toFixed(6), error: job.error || undefined, ms: job.doneAt - job.createdAt });
    this._notify(job);
  }

  async _run(job, messages, maxTokens, extra) {
    const { cfg } = this;
    job.inputEstimate = approxTokens(messages.map((m) => m.content).join('\n'));
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: job.ac.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}`, 'X-Title': 'ai-gateway' },
      body: JSON.stringify({
        ...(extra || {}),
        model: job.model.id, messages, stream: true,
        max_tokens: maxTokens || cfg.maxOutputTokens,
        usage: { include: true },                 // OpenRouter: trả usage + cost
        stream_options: { include_usage: true },  // OpenAI: trả usage ở chunk cuối
      }),
    });
    if (!res.ok) {
      const t = (await res.text()).slice(0, 300);
      throw new Error(`Provider trả lỗi ${res.status}: ${t.replace(/\s+/g, ' ')}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue; // bỏ comment ": OPENROUTER PROCESSING"
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.error) throw new Error(`Provider: ${j.error.message || JSON.stringify(j.error)}`.slice(0, 300));
          if (j.usage) job.usage = j.usage;
          const piece = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (piece) { job.text += piece; this._notify(job); }
        }
      }
      this._finish(job);
    } catch (e) {
      if (job.ac.signal.aborted) this._finish(job, { error: 'Đã dừng' });
      else throw e;
    }
  }

  sweep(now = Date.now()) {
    for (const [id, j] of this.jobs) if (j.done && now - j.doneAt > JOB_TTL_MS) this.jobs.delete(id);
  }
}

module.exports = { JobManager, approxTokens };
