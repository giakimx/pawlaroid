import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const output = new URL('./dist/', import.meta.url);
const destination = path => new URL(path, output);
const source = path => new URL(path, import.meta.url);

await rm(output, { recursive: true, force: true });
await mkdir(destination('src/vendor/'), { recursive: true });
const page = await readFile(source('index.html'), 'utf8');
await Promise.all([
  writeFile(destination('index.html'), page.replace('<head>', '<head>\n  <meta name="pawlaroid-mode" content="design-demo">')
    .replace('Turn your favorite pet photo into a personalized Pawlaroid T-shirt.', 'Try a pet photo on a virtual Pawlaroid tee in this interactive design demo.')),
  cp(source('src/'), destination('src/'), { recursive: true }),
  ...['landing', 'logos', 'mockups'].map(name =>
    cp(source('assets/' + name), destination('assets/' + name), { recursive: true })),
  copyFile(new URL(import.meta.resolve('heic-to/csp')), destination('src/vendor/heic-to.js')),
]);
