import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { loadPolicyContent } from './legal/render.mjs';

const output = new URL('./dist/', import.meta.url);
const destination = path => new URL(path, output);
const source = path => new URL(path, import.meta.url);
const storefront = process.env.VERCEL_ENV === 'production' || process.env.PAWLAROID_BUILD_MODE === 'storefront';

await rm(output, { recursive: true, force: true });
await mkdir(destination('src/vendor/'), { recursive: true });
const page = await readFile(source('index.html'), 'utf8');
const sitePage = storefront ? page : page
  .replace('<head>', '<head>\n  <meta name="pawlaroid-mode" content="design-demo">')
  .replace('Turn your favorite pet photo into a personalized Pawlaroid T-shirt.', 'Try a pet photo on a virtual Pawlaroid tee in this interactive design demo.');
const policyContent = storefront ? await loadPolicyContent() : null;
await Promise.all([
  writeFile(destination('index.html'), sitePage),
  cp(source('src/'), destination('src/'), { recursive: true }),
  ...['landing', 'logos', 'mockups', 'payment', 'fonts'].map(name =>
    cp(source('assets/' + name), destination('assets/' + name), { recursive: true })),
  copyFile(new URL(import.meta.resolve('heic-to/csp')), destination('src/vendor/heic-to.js')),
  ...(storefront ? [build({
    stdin: { contents: "export { put } from '@vercel/blob/client';", resolveDir: fileURLToPath(source('.')) },
    outfile: fileURLToPath(destination('src/vendor/checkout-upload.js')),
    bundle: true, platform: 'browser', format: 'esm', minify: true,
  })] : []),
  ...(policyContent ? [writeFile(destination('storefront-policies.json'), JSON.stringify(policyContent))] : []),
  ...(policyContent && process.env.VERCEL !== '1'
    ? [writeFile(destination('policy-content.json'), JSON.stringify({ ...policyContent, checkoutMode: 'demo' }))] : []),
]);
