import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { loadPolicyContent } from './legal/render.mjs';

const output = new URL('./dist/', import.meta.url);
const destination = path => new URL(path, output);
const source = path => new URL(path, import.meta.url);

await rm(output, { recursive: true, force: true });
await mkdir(destination('src/vendor/'), { recursive: true });
await Promise.all([
  copyFile(source('index.html'), destination('index.html')),
  cp(source('src/'), destination('src/'), { recursive: true }),
  ...['landing', 'logos', 'mockups'].map(name =>
    cp(source('assets/' + name), destination('assets/' + name), { recursive: true })),
  copyFile(new URL(import.meta.resolve('heic-to/csp')), destination('src/vendor/heic-to.js')),
  writeFile(destination('policy-content.json'), JSON.stringify({
    ...await loadPolicyContent(),
    checkoutMode: 'unavailable',
  })),
]);
