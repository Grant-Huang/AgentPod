/**
 * 本机转发：上游发完 [DONE] 后不断开连接时，由它收尾，避免客户端空等到超时。
 * 只监听 127.0.0.1，不改请求和回答的内容，不保存、不打印密钥。
 */
import http from 'node:http';

export async function startRelay(upstream) {
  const base = upstream.replace(/\/+$/, '');
  const server = http.createServer(async (req, res) => {
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => ['authorization', 'content-type', 'accept'].includes(k)));
      const r = await fetch(base + req.url.replace(/^\/v1/, ''), { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, signal: abort.signal });
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
      if (!r.body) { res.end(); return; }
      let tail = '';
      const text = new TextDecoder();
      for await (const chunk of r.body) {
        res.write(chunk);
        tail = (tail + text.decode(chunk, { stream: true })).slice(-200);
        if (/(?:^|\n)data:\s*\[DONE\]\s*\n/.test(tail)) break;
      }
      res.end();
    } catch {
      if (res.headersSent) res.destroy(); else res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":{"message":"上游连接失败"}}');
    }
  });
  // 本地模型读长素材时可能几分钟才出第一个字
  server.requestTimeout = 0;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + server.address().port + '/v1', close: () => { server.closeAllConnections(); server.close(); } };
}
