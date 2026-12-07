import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const chromePath = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : 'google-chrome');
const profile = await mkdtemp(join(tmpdir(), 'pawlaroid-chrome-'));
const port = process.env.TEST_PORT || '4174';
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: port }, stdio: 'inherit' });
const chrome = spawn(chromePath, ['--headless', '--no-first-run', '--disable-background-networking',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
let socket;

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const result = await predicate();
    if (result) return result;
    await delay(50);
  }
  throw new Error('Timed out waiting for ' + label);
}

try {
  const debugPort = (await waitFor(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null), 'Chrome')).split('\n')[0];
  await waitFor(() => fetch(origin).then(response => response.ok).catch(() => false), 'server');
  const [tab] = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const requests = new Map();
  const errors = [];
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails);
    const pending = requests.get(event.id);
    if (!pending) return;
    requests.delete(event.id);
    if (event.error) pending.reject(new Error(event.error.message));
    else pending.resolve(event.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    requests.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const wait = expression => waitFor(() => evaluate(expression), expression);
  const heading = value => wait(`document.querySelector('h1')?.textContent === ${JSON.stringify(value)}`);
  const cropReady = () => wait('document.querySelector("#approve:enabled") !== null');
  const reviewReady = () => wait('document.querySelector("#artwork")?.width > 300');
  const checked = name => evaluate(`document.querySelector('[name="${name}"]:checked')?.value`);
  const artwork = async () => createHash('sha256').update(await evaluate('document.querySelector("#artwork").toDataURL()')).digest('hex');
  const resize = (width, height, mobile) => send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
  const fits = () => evaluate('document.documentElement.scrollWidth <= innerWidth');
  const screenshots = process.env.PAWLAROID_SCREENSHOTS;
  const capture = async name => {
    if (!screenshots) return;
    await mkdir(screenshots, { recursive: true });
    await evaluate('Promise.all(Array.from(document.images, img => img.decode().catch(() => {})))');
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(screenshots, name + '.png'), Buffer.from(data, 'base64'));
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await resize(1440, 900, false);
  await send('Page.navigate', { url: origin });
  await wait('document.querySelector(".hero-button") !== null');
  assert.equal(await fits(), true);
  await wait('document.querySelector(".hero-tees.is-playing") !== null');
  assert.deepEqual(await evaluate(`(() => {
    const images = [...document.querySelectorAll('.hero-photo')];
    return [500, 1500, 14500, 15500].map(time => {
      for (const image of images) image.getAnimations()[0].currentTime = time;
      return images.flatMap((image, index) => getComputedStyle(image).visibility === 'visible' ? [index + 49] : []);
    });
  })()`), [[49], [50], [63], [49]]);
  assert.equal(await evaluate(`(() => {
    const logo = document.querySelector('.brand').getBoundingClientRect();
    return Math.abs(logo.left + logo.width / 2 - document.documentElement.clientWidth / 2) < 1;
  })()`), true);
  await capture('desktop');
  await click('.bag-link');
  await wait('document.querySelector("#bag-drawer[open]").textContent.includes("Your bag is empty.")');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait('document.querySelector("#bag-drawer[open]") === null');
  assert.equal(await evaluate('document.querySelectorAll(".footer-links a").length'), 4);
  assert.deepEqual(await evaluate(`(() => {
    const instagram = document.querySelector('.footer-links a');
    return [instagram.href, instagram.target, !!instagram.querySelector('svg')];
  })()`), ['https://www.instagram.com/pawlaroid.co/', '_blank', true]);
  await click('.footer-links a[href="/policies#customer-care"]');
  assert.equal(await evaluate('document.activeElement.id'), 'customer-care');
  assert.equal(await evaluate('document.querySelectorAll(".policy-section").length'), 1);
  assert.equal(await evaluate('document.querySelectorAll(".policy-navigation a").length'), 5);
  await click('.policy-navigation a[href="/policies#contact-us"]');
  assert.equal(await evaluate('document.querySelector("#contact-us a[href*=instagram]").textContent'), '@pawlaroid.co');
  assert.equal(await evaluate('document.querySelector("#contact-us a[href*=instagram]").href'), 'https://www.instagram.com/pawlaroid.co/');
  assert.equal(await evaluate('document.querySelector("#contact-us a[href*=instagram]").target'), '_blank');
  assert.equal(await evaluate('document.querySelector(".policy-page").innerHTML.includes("AGENT NOTES")'), false);
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".policy-navigation ul")).display'), 'flex');
  await click('.policy-navigation a[href="/policies#shipping-delivery"]');
  assert.equal(await evaluate('document.querySelector(".policy-navigation [aria-current]").textContent'), 'Shipping & Delivery');
  await send('Page.navigate', { url: origin + '/policies#privacy-policy' });
  await wait('document.activeElement.id === "privacy-policy"');
  assert.equal(await evaluate('document.querySelector("#privacy-policy h2").textContent'), 'Privacy Policy');
  assert.equal(await evaluate('document.querySelectorAll(".policy-navigation a").length'), 2);
  await click('.policy-navigation a[href="/policies#terms-and-conditions"]');
  assert.equal(await evaluate('document.querySelector("#terms-and-conditions h2").textContent'), 'Terms & Conditions');
  assert.deepEqual(await evaluate(`(() => {
    const brand = document.querySelector('.brand');
    const logo = brand.getBoundingClientRect();
    return [Math.abs(logo.left + logo.width / 2 - document.documentElement.clientWidth / 2) < 1,
      getComputedStyle(brand, '::after').backgroundColor];
  })()`), [true, 'rgb(0, 88, 121)']);
  await click('.brand');
  await click('.hero-button');
  await heading('Choose a pet photo.');
  assert.equal(await evaluate('document.querySelector(".photo-privacy a").getAttribute("href")'), '/policies#privacy-policy');
  await evaluate(`window.uploadFixture = async (width, height, mime, type = 'change', exif = false) => {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#66432b'); gradient.addColorStop(1, '#aecd94');
    context.fillStyle = gradient; context.fillRect(0, 0, width, height);
    let contents = mime === 'text/plain' ? 'not a photo' : await new Promise(resolve => canvas.toBlob(resolve, mime));
    if (exif) {
      const bytes = new Uint8Array(await contents.arrayBuffer());
      const orientation = Uint8Array.of(255,225,0,34,69,120,105,102,0,0,73,73,42,0,8,0,0,0,1,0,18,1,3,0,1,0,0,0,6,0,0,0,0,0,0,0);
      contents = new Blob([bytes.slice(0, 2), orientation, bytes.slice(2)], { type: mime });
    }
    const transfer = new DataTransfer();
    transfer.items.add(new File([contents], 'fixture', { type: mime }));
    const input = document.querySelector('#photo');
    if (type === 'drop') document.querySelector('[data-drop]').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true }));
    else {
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }`);
  const heicFixture = (await readFile(new URL('./fixtures/portrait.heic', import.meta.url))).toString('base64');
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    const photo = Uint8Array.from(atob('${heicFixture}'), character => character.charCodeAt(0));
    transfer.items.add(new File([photo], 'portrait.HEIC'));
    const input = document.querySelector('#photo');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await cropReady();
  assert.equal(await checked('orientation'), 'vertical');
  await click('.replace-photo');
  await heading('Choose a pet photo.');
  await evaluate("uploadFixture(2, 2, 'text/plain')");
  await wait('document.querySelector("#notice")?.textContent.includes("valid JPEG or PNG")');

  for (const [size, expected] of [[32, 'could not be opened'], [20000, 'dimensions are unsupported']]) {
    await evaluate(`(() => {
      const header = new DataView(new ArrayBuffer(33));
      [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, ${size}, ${size}].forEach((value, index) => header.setUint32(index * 4, value));
      const transfer = new DataTransfer();
      transfer.items.add(new File([header.buffer], 'broken.png', { type: 'image/png' }));
      const input = document.querySelector('#photo');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await wait(`document.querySelector("#notice")?.textContent.includes(${JSON.stringify(expected)})`);
  }

  const start = performance.now();
  await evaluate("uploadFixture(640, 480, 'image/jpeg', 'change', true)");
  await cropReady();
  assert.equal(await checked('orientation'), 'vertical');
  await click('[value="horizontal"]');
  assert.equal(await checked('orientation'), 'horizontal');
  await wait('!document.querySelector("#quality").hidden');
  const centeredArt = await artwork();
  await evaluate(`const zoom = document.querySelector('#zoom'); zoom.value = 2; zoom.dispatchEvent(new Event('input', { bubbles: true })); zoom.dispatchEvent(new Event('change', { bubbles: true }));`);
  const zoomed = await artwork();
  assert.notEqual(zoomed, centeredArt);
  await evaluate(`document.querySelector('#artwork').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  assert.notEqual(await artwork(), zoomed);
  const keyboardCrop = await artwork();
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const [x, y] = await evaluate('Array.from((() => { const r = document.querySelector("#artwork").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })())');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 65, y: y, buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 65, y: y, button: 'left', clickCount: 1 });
  assert.notEqual(await artwork(), keyboardCrop);
  await click('[data-action="reset"]');
  assert.equal(await artwork(), centeredArt);
  await click('#approve');
  await heading('Your Pawlaroid Tee');
  await reviewReady();
  assert.equal(await evaluate('document.querySelector("#save-item").disabled'), true);
  assert.equal(await evaluate('document.querySelector("#batch-progress").position'), 0.713);
  assert.equal(await evaluate(`(() => {
    const shirt = document.querySelector('#shirt-front .tee').getBoundingClientRect();
    const art = document.querySelector('#shirt-front .tee-art').getBoundingClientRect();
    return Math.abs(shirt.x + shirt.width / 2 - art.x - art.width / 2) < 1;
  })()`), true);
  await click('[data-action="flip-tee"]');
  assert.equal(await evaluate('document.querySelector("#shirt-front").hidden'), true);
  assert.equal(await evaluate('document.querySelector("#shirt-back").hidden'), false);
  await click('[data-action="flip-tee"]');
  assert.equal(await evaluate('document.querySelector("#shirt-front").hidden'), false);
  await evaluate('history.back()');
  await cropReady();
  assert.equal(await artwork(), centeredArt);
  await evaluate('history.forward()');
  await reviewReady();
  await click('.progress a[href="/create?step=1"]');
  await heading('Choose a pet photo.');
  await click('.progress a[href="/create?step=2"]');
  await cropReady();
  assert.equal(await artwork(), centeredArt);
  await click('.progress a[href="/create?step=3"]');
  await reviewReady();
  const approvedArtwork = await artwork();
  await click('[value="M"]');
  await click('#save-item');
  await heading('YOUR BAG');
  const savedArtwork = await evaluate(`(async () => {
    const image = document.querySelector('.cart-item > .tee .tee-art img');
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL();
  })()`);
  assert.equal(createHash('sha256').update(savedArtwork).digest('hex'), approvedArtwork);
  console.log(`Desktop scripted upload to cart: ${((performance.now() - start) / 1000).toFixed(2)} s (automation timing, excludes human decisions).`);

  await click('[data-action="new"]');
  await heading('Choose a pet photo.');
  await evaluate("uploadFixture(640, 480, 'image/jpeg', 'drop', true)");
  await cropReady();
  assert.equal(await checked('orientation'), 'vertical');
  await click('#approve');
  await reviewReady();
  await click('[value="L"]');
  await click('#save-item');
  await heading('YOUR BAG');
  assert.equal(await evaluate('document.querySelectorAll(".cart-item").length'), 2);
  assert.equal(await evaluate('document.querySelector(".total strong").textContent'), '$64.00');

  await resize(320, 800, true);
  assert.deepEqual(await evaluate(`(() => {
    const logo = document.querySelector('.brand');
    const bounds = logo.getBoundingClientRect();
    return [Math.abs(bounds.left + bounds.width / 2 - document.documentElement.clientWidth / 2) < 1,
      getComputedStyle(logo, '::after').backgroundColor];
  })()`), [true, 'rgb(0, 88, 121)']);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await click('.cart-item [data-action="edit"]');
  await reviewReady();
  assert.equal(await fits(), true);
  assert.equal(await checked('size'), 'M');
  await click('a[href*="step=2"]');
  await cropReady();
  assert.equal(await artwork(), centeredArt);
  const bounds = await evaluate('document.querySelector("#artwork").getBoundingClientRect().toJSON()');
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: bounds.x + bounds.width / 2 + 42, y: bounds.y + bounds.height / 2 + 20 }] });
  await waitFor(async () => (await artwork()) !== centeredArt, 'touch drag to update the crop');
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await capture('mobile-crop');
  await click('#approve');
  await reviewReady();
  await capture('mobile-review');
  await click('.size-guide summary');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".size-guide tbody tr:last-child > *"), cell => cell.textContent)'), ['3XL', '30.71', '23.82', '24.61', '9.45']);
  await click('[name="size-unit"][value="cm"]');
  assert.equal(await evaluate('document.querySelector(".size-guide table").getAttribute("aria-label")'), 'Garment measurements in centimeters');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".size-guide tbody tr:last-child > *"), cell => cell.textContent)'), ['3XL', '78', '60.5', '62.5', '24']);
  await click('[name="size-unit"][value="in"]');
  assert.equal(await evaluate('document.querySelector(".size-guide table").getAttribute("aria-label")'), 'Garment measurements in inches');
  assert.equal(await fits(), true);
  await click('[value="3XL"]');
  assert.equal(await checked('size'), '3XL');
  await click('[value="S"]');
  await click('#save-item');
  await heading('YOUR BAG');
  assert.equal(await evaluate('document.querySelectorAll(".cart-item").length'), 2);
  await evaluate(`const qty = document.querySelector('[data-qty]'); qty.value = '2'; qty.dispatchEvent(new Event('change', { bubbles: true }));`);
  await wait('document.querySelector(".total strong").textContent === "$96.00"');
  await send('Page.reload');
  await wait('document.querySelector(".total strong")?.textContent === "$96.00"');
  assert.equal(await fits(), true);
  assert.match(await evaluate('document.querySelector(".line-details").textContent'), /Size S/);
  await click('.bag-link');
  assert.equal(await evaluate('document.querySelectorAll("#bag-drawer[open] li").length'), 2);
  await click('#bag-drawer a[href="/cart"]');
  assert.equal(await evaluate('document.querySelector("#bag-drawer").open'), false);
  assert.deepEqual(await evaluate('Promise.all(Array.from(document.querySelectorAll(".cart-item > .tee .tee-art img"), async image => { await image.decode(); return Math.max(image.naturalWidth, image.naturalHeight); }))'), [1200, 1200]);
  await click('[data-action="preview-item"]');
  assert.equal(await evaluate('document.querySelector(".cart-preview").open'), true);
  assert.equal(await evaluate('document.querySelector(".cart-preview img[alt^=Back]").getAttribute("src").includes("blank-back")'), true);
  assert.equal(await fits(), true);
  const zoomPoint = await evaluate(`(() => {
    const bounds = document.querySelector('.cart-preview[open] [data-front] .tee').getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  })()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [zoomPoint] });
  await wait('document.querySelector(".cart-preview[open] .tee.is-zoomed") !== null');
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: zoomPoint.x + 30, y: zoomPoint.y }] });
  await wait('parseFloat(document.querySelector(".cart-preview[open] .tee.is-zoomed").style.transformOrigin) > 55');
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait('document.querySelector(".cart-preview[open] .tee.is-zoomed") === null');
  await click('.cart-preview[open] [data-action="close-dialog"]');
  assert.equal(await evaluate('document.querySelector(".cart-preview").open'), false);
  await click('[data-action="preview-item"]');
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 4, y: 4 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait('document.querySelector(".cart-preview[open]") === null');
  await send('Page.navigate', { url: origin + '/shop/stripe' });
  await heading('YOUR BAG');
  assert.equal(await evaluate('location.pathname'), '/cart');
  assert.match(await evaluate('document.querySelector(".checkout-policies").textContent'), /Final sale/);
  assert.equal(await evaluate('document.querySelector("#cart-checkout").disabled'), true);
  await click('#policy-acknowledgment');
  await click('#cart-checkout');
  await heading('Simulated checkout');
  await click('a[href="/cart"].text-link');
  await heading('YOUR BAG');
  await evaluate('document.querySelectorAll("[data-action=remove]")[1].click()');
  await wait('document.querySelector(".total strong")?.textContent === "$64.00"');
  assert.equal(await evaluate('document.querySelector("#cart-checkout").disabled'), true);
  await click('#policy-acknowledgment');
  await click('#cart-checkout');
  await heading('Simulated checkout');
  await click('[data-action="confirm"]');
  await heading('Simulated order placed.');
  const reference = await evaluate('document.querySelector("main p strong").textContent');
  await send('Page.reload');
  await heading('Simulated order placed.');
  assert.equal(await evaluate('document.querySelector("main p strong").textContent'), reference);
  assert.equal(await evaluate('document.querySelector(".bag-count").textContent'), '0');
  await click('.brand');
  await wait('document.querySelector(".hero-button") !== null');
  assert.equal(await fits(), true);
  await capture('mobile');
  await click('.hero-button');
  await heading('Choose a pet photo.');
  await evaluate(`(async () => { const canvasFixture = document.createElement('canvas'); canvasFixture.width = canvasFixture.height = 320;
    const context = canvasFixture.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 320, 320);
    const blobFixture = await new Promise(resolve => canvasFixture.toBlob(resolve));
    const transferFixture = new DataTransfer();
    transferFixture.items.add(new File([blobFixture], 'square.png', { type: 'image/png' }));
    const inputFixture = document.querySelector('#photo'); inputFixture.files = transferFixture.files;
    inputFixture.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await cropReady();
  assert.equal(await checked('orientation'), 'horizontal');
  assert.deepEqual(await evaluate(`(() => {
    const canvas = document.querySelector('#artwork');
    const context = canvas.getContext('2d');
    const center = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0];
    const border = context.getImageData(0, 0, 1, 1).data[0];
    return [center < 245, border];
  })()`), [true, 255]);
  await click('.brand');
  await wait('document.querySelector(".hero-button")?.getAttribute("href") === "/create?step=2"');
  await send('Page.reload');
  await wait('document.querySelector(".hero-button")?.getAttribute("href") === "/create?step=2"');
  await click('.hero-button');
  await cropReady();
  assert.equal(await checked('orientation'), 'horizontal');
  assert.deepEqual(errors, []);
  console.log('Passed Chrome journey at 1440px and 320px: upload validation, EXIF and square handling, drag/touch/keyboard crop, history, distinct lines, edit, refresh, quantity, cancel, remove and simulated confirmation.');
} finally {
  socket?.close();
  server.kill();
  const exited = new Promise(resolve => chrome.once('exit', resolve));
  if (chrome.exitCode === null && chrome.kill()) await exited;
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
