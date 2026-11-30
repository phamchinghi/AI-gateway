'use strict';

const TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;

// Danh sách model + giá lấy TRỰC TIẾP từ provider (GET {base}/models), cache 10 phút.
// Không hard-code model nào. Provider không có /models hoặc không có giá -> giá "chưa biết".
class ModelCatalog {
  constructor(cfg, log = () => {}) { this.cfg = cfg; this.log = log; this.cache = null; this.at = 0; this.inflight = null; }

  async list() {
    if (this.cache && Date.now() - this.at < TTL_MS) return this.cache;
    if (!this.inflight) this.inflight = this._fetch().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async _fetch() {
    try {
      const r = await fetch(`${this.cfg.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.cfg.apiKey}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const per1m = (x) => (x === undefined || x === null || x === '' || isNaN(+x) ? null : +x * 1e6);
      this.cache = (j.data || []).map((m) => ({
        id: String(m.id),
        name: m.name || undefined,
        context_length: m.context_length || undefined,
        in: per1m(m.pricing && m.pricing.prompt),
        out: per1m(m.pricing && m.pricing.completion),
      }));
      this.at = Date.now();
    } catch (e) {
      this.log('catalog_error', { msg: e.message });
      if (!this.cache) this.cache = []; // lần đầu lỗi: danh sách rỗng, thử lại sau TTL ngắn
      this.at = Date.now() - TTL_MS + 30000;
    }
    return this.cache;
  }

  // Giá của 1 model (USD / 1M token); known=false nếu provider không công bố.
  async price(id) {
    const m = (await this.list()).find((x) => x.id === id);
    const known = !!m && m.in !== null && m.out !== null;
    return { id, in: known ? m.in : 0, out: known ? m.out : 0, known };
  }
}

module.exports = { ModelCatalog };
