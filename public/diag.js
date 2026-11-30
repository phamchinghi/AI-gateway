'use strict';
(() => {
  const out = document.getElementById('out'), btn = document.getElementById('run');
  const line = (s) => { out.textContent += s + '\n'; };

  async function ping() {
    const t = [];
    for (let i = 0; i < 3; i++) { const a = performance.now(); await fetch('/api/diag/ping', { cache: 'no-store' }); t.push(Math.round(performance.now() - a)); }
    line(`[1] Ping 3 lần: ${t.join(', ')} ms  -> ${Math.max(...t) < 2000 ? 'OK' : 'CHẬM'}`);
  }

  async function sse(pad) {
    const start = performance.now(), arrivals = [];
    const r = await fetch(`/api/diag/sse?n=8&pad=${pad ? 1 : 0}`, { cache: 'no-store' });
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const b = buf.slice(0, i); buf = buf.slice(i + 2);
        if (b.includes('data:')) arrivals.push(Math.round(performance.now() - start));
      }
    }
    const spread = arrivals.length > 1 ? arrivals[arrivals.length - 1] - arrivals[0] : 0;
    const streamed = arrivals.length >= 8 && spread > 5000;
    line(`[2${pad ? 'a' : 'b'}] SSE ${pad ? 'có' : 'không'} padding: sự kiện đến lúc (ms): ${arrivals.join(', ')}`);
    line(`     -> ${streamed ? 'STREAM THẬT (không bị buffer)' : 'BỊ BUFFER (đến dồn một lúc) -> app sẽ tự dùng polling'}`);
  }

  async function hold(sec) {
    const a = performance.now();
    try {
      const r = await fetch(`/api/diag/hold?s=${sec}`, { cache: 'no-store' });
      await r.json();
      line(`[3] Giữ kết nối ${sec}s: OK (${Math.round((performance.now() - a) / 1000)}s)`);
    } catch (e) {
      line(`[3] Giữ kết nối ${sec}s: BỊ CẮT sau ${Math.round((performance.now() - a) / 1000)}s -> proxy có idle timeout; app dùng polling nên vẫn chạy được`);
    }
  }

  btn.addEventListener('click', async () => {
    btn.disabled = true; out.textContent = '';
    line(`Trình duyệt: ${navigator.userAgent}`);
    line(`Giao thức trang: ${location.protocol}`);
    try {
      await ping();
      await sse(true);
      await sse(false);
      await hold(65);
    } catch (e) { line('Lỗi: ' + e.message); }
    line('Xong. Gửi lại kết quả này cho người triển khai.');
    btn.disabled = false;
  });
})();
