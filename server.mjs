import { loadPolicyContent } from './legal/render.mjs';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { calculatesTax, checkoutMode, checkoutRequest, storesOrderFiles } from './stripe-checkout.mjs';
import { robots, sitemap, storefrontHome, storefrontProduct } from './storefront-html.mjs';
import { productPath } from './src/storefront-product.js';

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml', ttf: 'font/ttf', mp4: 'video/mp4' };
const routes = new Set(['/', '/create', '/cart', '/checkout', '/shop/stripe', '/order/success', '/policies']);
const policies = await loadPolicyContent();
const policyContent = JSON.stringify({ ...policies, checkoutMode, calculatesTax, storesOrderFiles });
const heicDecoder = new URL(import.meta.resolve('heic-to/csp'));
const port = Number(process.env.PORT || 4173);

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const { pathname } = url;
  if (pathname === '/' || pathname === productPath || pathname === '/robots.txt' || pathname === '/sitemap.xml') {
    const content = pathname === '/robots.txt' ? robots : pathname === '/sitemap.xml' ? sitemap
      : (pathname === '/' ? storefrontHome : storefrontProduct)(await readFile(new URL('./index.html', import.meta.url), 'utf8'));
    const type = { '/robots.txt': 'text/plain', '/sitemap.xml': 'application/xml' }[pathname] ?? 'text/html';
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }).end(request.method === 'HEAD' ? undefined : content);
    return;
  }
  if (pathname.startsWith('/api/checkout/')) {
    await checkoutRequest(request, response, url, policies.version);
    return;
  }
  if (['/policy-content.json', '/api/checkout/config', '/storefront-policies.json'].includes(pathname)) {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(pathname === '/storefront-policies.json' ? JSON.stringify(policies) : policyContent);
    return;
  }
  if (pathname === '/src/vendor/heic-to.js') {
    response.writeHead(200, { 'Content-Type': types.js });
    createReadStream(heicDecoder).pipe(response);
    return;
  }
  const path = routes.has(pathname) ? '/index.html' : pathname;
  const extension = path.split('.').pop();
  if (!(path === '/index.html' || /^\/(src|assets)\/[\w/.-]+$/.test(path)) || !Object.hasOwn(types, extension)) {
    response.writeHead(404).end();
    return;
  }
  const file = new URL('.' + path, import.meta.url);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  const receiptHeaders = pathname === '/order/success' ? { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'private, no-store' } : {};
  const headers = { 'Content-Type': types[extension], ...receiptHeaders };
  if (extension === 'mp4') {
    headers['Accept-Ranges'] = 'bytes';
    headers['Content-Length'] = info.size;
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
      if (start > end) return response.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
      headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      headers['Content-Length'] = end - start + 1;
      response.writeHead(206, headers);
      if (request.method === 'HEAD') return response.end();
      return createReadStream(file, { start, end }).pipe(response);
    }
  }
  response.writeHead(200, headers);
  if (request.method === 'HEAD') return response.end();
  createReadStream(file).pipe(response);
}).listen(port, process.env.PAWLAROID_BIND_HOST || '127.0.0.1', () => console.log(`Pawlaroid • port ${port}`));
