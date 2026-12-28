import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import ipaddr from 'ipaddr.js';
import { parseDocument, DomUtils } from 'htmlparser2';

export function publicHost(url: URL) {
  return (
    url.protocol === 'https:' &&
    url.href.length <= 2000 &&
    !url.port &&
    !url.username &&
    !url.password &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) &&
    !/\.(local|localhost|internal|home|lan)$/i.test(url.hostname)
  );
}

export class UnsafeAddress extends Error {}

export function publicAddress(address: string) {
  const ip = ipaddr.parse(address);
  return ip.kind() === 'ipv4' && ip.range() === 'unicast';
}

export function scoped(root: URL, raw: string, base = root) {
  const url = URL.parse(raw, base);
  if (!url || !publicHost(url) || url.origin !== root.origin || url.search || /%(?:2f|5c|25|00|2e)/i.test(url.pathname))
    return;
  const prefix = root.pathname.replace(/\/$/, '');
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return;
  url.hash = '';
  return url;
}

// Connect directly to the checked address. Keep the original host for TLS and HTTP.
export async function readPublic(url: URL, root: URL, signal: AbortSignal, redirects = 2): Promise<string> {
  if (!publicHost(url) || url.origin !== root.origin) throw Error('invalid document URL');
  signal.throwIfAborted();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(7000)]);
  const { address } = await lookup(url.hostname, { family: 4 });
  if (!publicAddress(address)) throw new UnsafeAddress('non-public address');
  timeout.throwIfAborted();
  return new Promise((resolve, reject) => {
    get(
      url,
      {
        signal: timeout,
        agent: false,
        family: 4,
        lookup: (_host, _options, done) => done(null, address, 4),
        headers: {
          'User-Agent': 'AgentPod-Docs/1.0',
          Accept: 'text/markdown, text/plain, text/html, application/xml, text/xml',
        },
      },
      (res) => {
        res.on('error', reject);
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && redirects && res.headers.location) {
          const next = scoped(root, res.headers.location, url);
          res.destroy();
          if (next) return resolve(readPublic(next, root, signal, redirects - 1));
          return reject(Error('redirect outside document scope'));
        }
        if (
          status !== 200 ||
          !/^(text\/(plain|html|markdown|xml)|application\/(xml|xhtml\+xml))\b/i.test(res.headers['content-type'] ?? '')
        ) {
          res.destroy();
          return reject(Object.assign(Error('no document'), { status }));
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          if ((bytes += chunk.length) > 2_000_000) res.destroy(Error('document too large'));
          else chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      },
    ).on('error', reject);
  });
}

export function htmlPage(html: string) {
  const tree = parseDocument(html);
  const tags = (names: string[]) => DomUtils.findAll((e) => names.includes(e.name), tree.children);
  const title = DomUtils.textContent(tags(['h1', 'title']).at(-1) ?? []).trim();
  const anchors = tags(['a']).filter(a => a.attribs.href);
  const links = anchors
    .slice(0, 1500)
    .map((a) => ({ href: a.attribs.href, title: DomUtils.textContent(a).trim() }));
  for (const node of tags([
    'script',
    'style',
    'nav',
    'aside',
    'footer',
    'header',
    'noscript',
    'form',
    'svg',
    'template',
  ]))
    DomUtils.removeElement(node);
  // Sphinx 等生成器用 div[role=main] 标记正文，链接发现仍覆盖导航栏。
  const main = DomUtils.findOne(e => e.name === 'main' || e.attribs.role === 'main', tree.children);
  const articles = tags(['article']);
  const body = main ?? (articles.length === 1 ? articles[0] : undefined) ?? tags(['body'])[0] ?? tree;
  for (const node of tags(['h1','h2','h3','h4','h5','h6'])) {
    DomUtils.prepend(node, parseDocument('\n' + '#'.repeat(Number(node.name[1])) + ' ').children[0]);
  }
  for (const node of tags(['p', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'br', 'div'])) {
    DomUtils.append(node, parseDocument('\n').children[0]);
  }
  return {
    title,
    limited: anchors.length > 1500,
    links,
    text: DomUtils.textContent(body)
      .replace(/\n\s*\n+/g, '\n\n')
      .trim(),
  };
}
