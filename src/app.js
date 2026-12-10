import { instagramUrl, legalOperatorName, policyGroups, policyUrl } from './policies.js';
import { flashPresetVersion } from './flash-preset.js';
import { money, product } from './config.js';
import { productDetailsLabel, productPath, productSection } from './storefront-product.js';
import { artworkBlob, centered, cropFor, drawArtwork, frameFor, frontMockup, mockupPlacement, readPhoto, teePreviewBlob } from './image.js';
import { load, save } from './storage.js';
import { mapCheckoutLines } from './checkout-batches.js';

const app = document.querySelector('#app');
const blankShirt = frontMockup;
const bag = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4.5 8h15l1 13h-17l1-13Z"/><path d="M8.5 10V6a3.5 3.5 0 0 1 7 0v4"/></svg>';
const photosIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4h11a2 2 0 0 1 2 2v10"/><rect x="3" y="7" width="15" height="13" rx="2"/><circle cx="8" cy="11.5" r="1"/><path d="m4 18 4-4 3 2 3-4 4 4"/></svg>';
const pencilIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/></svg>';
const zoomIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5M8 10.5h5"/><path class="zoom-plus" d="M10.5 8v5"/></svg>';
const backShirt = '/assets/mockups/white-tee-blank-back.webp';
const chevron = '<span class="mockup-chevron" aria-hidden="true"></span>';
const arrow = '<span aria-hidden="true">→</span>';
const emptyDesign = () => ({ id: crypto.randomUUID(), source: null, orientation: 'horizontal', crop: { ...centered }, size: '', step: 1 });
const initial = () => ({ draft: emptyDesign(), edits: {}, cart: [], order: null });
let state = initial();
let notice = '';
let loadedStorage = false;
let busy = false;
let generation = 0;
let bitmap;
let urls = [];
let queue = Promise.resolve();
let acknowledgment = null;
let preparedUploads;
let checkoutAttempt;
const mobileLayout = window.matchMedia('(max-width: 720px)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const designDemo = document.querySelector('meta[name="pawlaroid-mode"]')?.content === 'design-demo';
let showLandingIntro = !designDemo && location.pathname === '/' && !reducedMotion.matches &&
  performance.getEntriesByType('navigation')[0]?.type !== 'back_forward';
let introTimer;
let policyContent;
let checkoutConfig;
let policyRequest;

async function readPolicies(url) {
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), 4000);
  try {
    const response = await fetch(url, { signal: request.signal });
    const result = response.ok ? await response.json() : null;
    return result?.version && result.sections?.['terms-and-conditions'] &&
      result.sections?.['returns-refunds'] ? result : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function refreshPolicies() {
  if (designDemo) return Promise.resolve();
  if (!policyRequest) {
    policyRequest = (async () => {
      const liveConfig = await readPolicies('/api/checkout/config') ?? await readPolicies('/policy-content.json');
      if (['live', 'test', 'demo', 'unavailable'].includes(liveConfig?.checkoutMode)) {
        checkoutConfig = liveConfig;
        policyContent = liveConfig;
        if (acknowledgment?.version !== policyContent.version) acknowledgment = null;
      } else {
        policyContent ??= await readPolicies('/storefront-policies.json');
      }
    })().finally(() => { policyRequest = null; });
  }
  return policyRequest;
}

const startupPolicies = refreshPolicies();
try {
  state = { ...state, ...await load() };
  loadedStorage = true;
} catch {
  // Continue in memory when the browser does not allow storage.
}
await startupPolicies;
const stripeActive = () => ['test', 'live'].includes(checkoutConfig?.checkoutMode);
const checkoutUnavailable = () => checkoutConfig?.checkoutMode === 'unavailable';
const storesOrderFiles = () => checkoutConfig?.storesOrderFiles === true;
const shippingCheckoutNote = () => `${stripeActive() && checkoutConfig.calculatesTax
  ? 'Shipping and tax are calculated at checkout.' : 'Tax included, shipping calculated at checkout.'}<br>Estimated shipping 2+ weeks.`;
let batchCount = product.batch.startingCount;
let stripeOrder = null;
const paymentReference = () => route().searchParams.get('order');

function localLineKey({ id, revision, size, orientation, quantity }) {
  return JSON.stringify([id, revision, size, orientation, quantity]);
}

async function checkoutJSON(url, options) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.policyChanged = response.status === 409 && /polic/i.test(result.error ?? '');
    throw error;
  }
  return result;
}

async function uploadCheckoutArtwork(attempt, kind, file, version, staged) {
  if (!checkoutConfig?.directArtworkUploads) {
    return checkoutJSON(`/api/checkout/artwork?attempt=${attempt}&kind=${kind}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Pawlaroid-Policy': version },
      body: file,
    });
  }

  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic' }[file.type];
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const key = `${kind}/${digest}.${extension}`;
  if (!staged.has(key)) {
    const request = checkoutJSON('/api/checkout/upload-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pawlaroid-Policy': version },
      body: JSON.stringify({ attempt, kind, extension, digest, size: file.size }),
    }).then(async ({ reference, ticket }) => {
      if (ticket) {
        const { put } = await import('/src/vendor/checkout-upload.js');
        await put(ticket.pathname, file, {
          access: 'private', token: ticket.token, contentType: 'application/octet-stream',
          multipart: file.size > 8 * 1024 * 1024,
        });
      }
      return reference;
    });
    staged.set(key, request);
  }
  return staged.get(key);
}

function getCheckoutAttempt() {
  if (checkoutAttempt) return checkoutAttempt;
  try { checkoutAttempt = sessionStorage.getItem('pawlaroid-checkout-attempt'); } catch {}
  checkoutAttempt ??= crypto.randomUUID();
  return checkoutAttempt;
}

function warmCheckout(cart, version) {
  if (!cart.length || cart.length > 10 || cart.some(item => !item.source?.original)) return;
  if (!checkoutConfig.directArtworkUploads) return;
  const attempt = getCheckoutAttempt();
  if (preparedUploads?.cart === cart && preparedUploads.attempt === attempt &&
      Date.now() - preparedUploads.created < 8 * 60_000) return;
  // Stage temporary files after acknowledgment. The Checkout button still creates the Stripe session.
  const files = stageOrderFiles(cart, attempt, version).catch(() => null);
  preparedUploads = { cart, attempt, files, created: Date.now() };
}

async function stageOrderFiles(cart, attempt, version) {
  if (cart.length > 10) throw new Error('Checkout supports up to 10 different designs per order.');
  if (cart.some(item => !item.source?.original)) {
    throw new Error('Edit each older design and upload its original photo again before checking out.');
  }
  const shirt = new Image();
  shirt.src = blankShirt;
  const shirtReady = shirt.decode();
  const staged = new Map();
  return mapCheckoutLines(cart, async item => {
    const { size, orientation, quantity, source, artwork } = item;
    const uploads = await Promise.allSettled([
      uploadCheckoutArtwork(attempt, 'original', source.original, version, staged),
      uploadCheckoutArtwork(attempt, 'print', artwork, version, staged),
      shirtReady.then(() => teePreviewBlob(item, shirt))
        .then(preview => uploadCheckoutArtwork(attempt, 'preview', preview, version, staged)),
    ]);
    const failure = uploads.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    const [original, print, preview] = uploads.map(result => result.value);
    return { size, orientation, quantity, original, print, preview };
  });
}

async function submitOrderFiles(attempt, endpoint) {
  const cart = state.cart;
  const { version } = acknowledgment;
  const prepared = preparedUploads?.cart === cart && preparedUploads.attempt === attempt &&
    Date.now() - preparedUploads.created < 8 * 60_000 ? preparedUploads.files : null;
  preparedUploads = null;
  const items = await prepared || await stageOrderFiles(cart, attempt, version);
  return checkoutJSON(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, attempt, accepted: true, version }),
  });
}

async function stripeCheckout() {
  let attempt = getCheckoutAttempt();
  for (let retry = 0; retry < 2; retry++) {
    try { sessionStorage.setItem('pawlaroid-checkout-attempt', attempt); } catch {}
    const result = await submitOrderFiles(attempt, '/api/checkout/session');
    if (result.expired) {
      checkoutAttempt = attempt = crypto.randomUUID();
      continue;
    }
    try {
      sessionStorage.setItem('pawlaroid-checkout-lines', JSON.stringify({
        order: result.id, lines: state.cart.map(localLineKey),
      }));
    } catch {}
    location.assign(result.url);
    return;
  }
  throw new Error('Checkout expired. Please try again.');
}

async function checkStripeOrder() {
  const id = paymentReference();
  if (!id || !/^[a-f0-9]{64}$/.test(id)) return;
  try {
    const session = route().searchParams.get('session_id');
    const endpoint = '/api/checkout/' + (session ? 'receipt' : 'status') + '?order=' + id;
    const options = session ? { headers: { Authorization: 'Bearer ' + session } } : {};
    const response = await fetch(endpoint, options);
    if (!response.ok) throw new Error('Order status unavailable');
    const { paid, receipt } = await response.json();
    stripeOrder = { id, paid, receipt };
    if (receipt) {
      if (route().pathname === '/order/success' && paymentReference() === id) render();
      receipt.previews = await mapCheckoutLines(receipt.items, async (_item, index) => {
        try {
          const preview = await fetch(`${endpoint}&preview=${index}`, options);
          if (preview.ok && preview.headers.get('Content-Type') === 'image/png') return await preview.blob();
        } catch {}
        return null;
      });
    }
    const pending = JSON.parse(sessionStorage.getItem('pawlaroid-checkout-lines') ?? 'null');
    if (paid && pending?.order === id) {
      const acceptedLines = new Set(pending.lines);
      const cart = state.cart.filter(item => !acceptedLines.has(localLineKey(item)));
      const edits = Object.fromEntries(Object.entries(state.edits).filter(([itemId]) => cart.some(item => item.id === itemId)));
      if (await commit({ ...state, cart, edits })) {
        checkoutAttempt = null;
        sessionStorage.removeItem('pawlaroid-checkout-attempt');
        sessionStorage.removeItem('pawlaroid-checkout-lines');
      }
    }
  } catch {
    if (stripeOrder?.id !== id) stripeOrder = { id, error: true };
  }
}

async function persist(snapshot = state, saveBag = false) {
  // A failed read may hide an existing bag. Keep this session in memory so it cannot overwrite that bag.
  if (!loadedStorage && !saveBag) return false;
  const copy = structuredClone(snapshot);
  const operation = queue.then(() => save(copy, saveBag)).then(() => true, () => false);
  queue = operation;
  return operation;
}

function storeDraft() {
  void persist();
}

const route = () => new URL(location.href);
const editId = () => route().searchParams.get('edit');
const design = () => state.edits[editId()] ?? state.draft;
const createUrl = (step, id = editId()) => `/create?step=${step}${id ? '&edit=' + encodeURIComponent(id) : ''}`;

function navigate(path, replace = false) {
  stopLandingIntro();
  history[replace ? 'replaceState' : 'pushState']({}, '', path);
  render(true);
}

function restartDesign(path, replace = false) {
  const edits = { ...state.edits };
  if (route().pathname === '/create' && editId()) delete edits[editId()];
  state = { ...state, draft: emptyDesign(), edits };
  notice = '';
  navigate(path, replace);
  storeDraft();
}

function action(label, name, classes = '', extra = '') {
  return `<button type="button" class="${classes}" data-action="${name}" ${extra}>${label}</button>`;
}

function link(label, href, classes = '', extra = '') {
  return `<a class="${classes}" data-route href="${href}" ${extra}>${label}</a>`;
}

function header() {
  const count = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  const shippingAnnouncement = `Free shipping to U.S. over ${money(product.shipping.freeOver).replace(/\.00$/, '')}`;
  return `<div class="site-masthead">
    ${designDemo ? '' : link(shippingAnnouncement, createUrl(1, null), 'shipping-banner', `data-restart aria-label="${shippingAnnouncement}. Start a new shirt"`)}
    <header class="site-header">
      ${link('<img src="/assets/logos/logo-black.svg" alt="Pawlaroid home" width="146" height="35">', '/', 'brand', 'data-restart')}
      ${designDemo ? '' : action(`${bag}<span>Bag <span aria-hidden="true">·</span> <span class="bag-count">${count}</span></span>`, 'open-bag', 'bag-link', 'aria-haspopup="dialog" aria-controls="bag-drawer"')}
    </header>
  </div>`;
}

const [customerCare, legal] = policyGroups;
const instagramIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>';

function footer() {
  return `<footer class="site-footer">
    <span>© ${legalOperatorName ?? 'Pawlaroid'}</span>
    ${designDemo ? '' : `<a class="footer-instagram" href="${instagramUrl}" target="_blank" rel="noopener noreferrer" aria-label="Pawlaroid on Instagram (opens in a new tab)">${instagramIcon}</a>`}
    <nav class="footer-links" aria-label="Footer"><ul>
      ${designDemo ? `<li>${link('Photo privacy', policyUrl('privacy-policy'))}</li>` : `<li>${link('Policies &amp; contact', policyUrl('customer-care'))}</li>
      ${legal.sections.map(({ id, title }) => `<li>${link(title, policyUrl(id))}</li>`).join('')}`}
    </ul></nav>
  </footer>`;
}

function landing() {
  const artwork = showLandingIntro
    ? '<video class="hero-video" src="/assets/landing/intro.mp4" poster="/assets/landing/intro-poster.webp" width="1256" height="1054" autoplay muted playsinline preload="auto" aria-hidden="true" disablepictureinpicture></video>'
    : Array.from({ length: 15 }, (_, index) =>
    `<img class="hero-photo" ${index === 0 ? 'src' : 'data-src'}="/assets/landing/tee-${index + 64}.webp"
      alt="" width="1256" height="1054" style="--frame-delay:${index}s"
      fetchpriority="${index === 0 ? 'high' : 'low'}">`).join('');
  return `<main id="main" tabindex="-1">
    <section class="hero">
      <div class="hero-copy">
        ${designDemo ? '<h1>Try a pet photo on a tee</h1>' : '<h1 class="hero-storefront-title">Essential tee<br class="hero-title-mobile-break"> with<br class="hero-title-desktop-break"> your pet<br class="hero-title-mobile-break"> in polaroid</h1>'}
      </div>
      <div class="hero-artwork">
        <div class="hero-tees" role="img" aria-label="White Pawlaroid tee with examples of framed pet photos">${artwork}</div>
      </div>
      ${designDemo ? `<div class="hero-actions">
        ${link(`Start with a photo ${chevron}`, createUrl(1, null), 'button hero-button', 'data-restart')}
      </div>` : '<p class="hero-actions intro-tagline">Custom Pet Photo T-Shirt,<br> made from your favorites</p>'}
    </section>
  </main>`;
}

function progress(step, reachedStep) {
  const labels = ['Upload', 'Frame photo', 'Review tee'];
  return `<ol class="progress" aria-label="Customization progress">${labels.map((label, index) => {
    const number = index + 1;
    const current = number === step;
    const reached = number <= reachedStep;
    const content = `<span aria-hidden="true">0${number}</span>${label}`;
    return `<li ${current ? 'aria-current="step"' : ''} class="${reached ? 'reached' : ''}">${reached && !current ? link(content, createUrl(number)) : content}</li>`;
  }).join('')}</ol>`;
}

function uploadView() {
  return `<section class="upload-stage" aria-labelledby="upload-title">
    <div class="upload-backdrop">
      <img class="upload-tee" src="${blankShirt}" alt="" width="1400" height="1400" fetchpriority="high">
    </div>
    <div class="upload-panel">
      <div class="upload-copy">
        <p class="eyebrow">STEP 01 / 03</p><h1 id="upload-title">Choose a pet photo.</h1>
        <p>Any photo works! We'll turn it into a Polaroid.</p>
      </div>
      <div class="drop-zone" data-drop>
        <div class="upload-icon" aria-hidden="true">${photosIcon}</div>
        <p class="drop-title">Drop your photo here</p>
        <p class="muted upload-formats">JPEG, PNG or HEIC · up to ${product.upload.bytes / 1048576} MB</p>
        <label class="button primary browse">Upload a photo<input id="photo" type="file" accept="image/jpeg,image/png,image/heic,image/heif,.jpeg,.jpg,.png,.heic,.heif"></label>
      </div>
      ${design().source ? link('Back to your photo', createUrl(2), 'text-link') : ''}
      <p id="upload-status" role="status" class="muted"></p>
    </div>
  </section>`;
}

function cropView(item) {
  return `<div class="studio-grid crop-grid">
    <div class="crop-heading">
      <p class="eyebrow">STEP 02 / 03</p><h1>Edit your pawlaroid photo</h1>
    </div>
    <div class="photo-column"><div class="preview-stage crop-stage">
      <p id="developing-photo" role="status">Developing your photo…</p>
      <canvas hidden id="artwork" class="crop-preview" tabindex="0" role="img" aria-label="Framed pet photo. Drag or use arrow keys to reposition." aria-describedby="crop-help"></canvas>
      <div class="crop-instructions">
        <p id="crop-help" class="muted fine"><strong class="crop-pointer-help">Drag the photo to adjust the crop</strong><strong class="crop-touch-help">Pinch to zoom and drag to adjust the crop</strong></p>
        ${action('Reset crop', 'reset', 'text-link', 'disabled')}
      </div>
    </div>${link(photosIcon + ' Try different image', createUrl(1), 'text-link photo-action replace-photo')}</div>
    <section class="studio-controls">
      <fieldset><legend>Photo orientation</legend>
        <div class="segments">${Object.entries({ horizontal: 'Horizontal (4:3)', vertical: 'Vertical (3:4)' }).map(([value, label]) =>
          `<label><input type="radio" name="orientation" value="${value}" ${item.orientation === value ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
      </fieldset>
      <div class="zoom"><label for="zoom">Zoom</label><output id="zoom-value" for="zoom"></output>
        <input id="zoom" type="range" min="1" max="${product.maxZoom}" step="0.01" value="${item.crop.zoom}">
      </div>
      <div class="actions">
        ${action('Looks good ' + arrow, 'approve', 'button primary', 'id="approve" disabled')}
      </div>
    </section>
  </div>`;
}

function tee(item, preview = false) {
  const frame = frameFor(item.orientation);
  const { x, y, width, height } = mockupPlacement(frame);
  const placement = `left:${x * 100}%;top:${y * 100}%;width:${width * 100}%;height:${height * 100}%`;
  let artwork = '<canvas id="artwork" aria-hidden="true"></canvas>';
  if (!preview) {
    const url = URL.createObjectURL(item.artwork);
    urls.push(url);
    artwork = `<img src="${url}" alt="">`;
  }
  const frameEdges = `--photo-side:${frame.side / frame.width * 100}%;--photo-top:${frame.top / frame.height * 100}%;--photo-bottom:${(frame.top + frame.photoHeight) / frame.height * 100}%`;
  return `<div class="tee"><img src="${blankShirt}" alt="White T-shirt with the framed pet photo on the chest" width="1400" height="1400"${preview ? ' fetchpriority="high"' : ''}>
    <div class="tee-art" style="${placement}">${artwork}</div>
    <div class="tee-frame-tone" style="${placement};${frameEdges};--frame-tone:${product.mockup.frameTone}" aria-hidden="true"></div>
  </div>`;
}

function teeBack() {
  return `<div class="tee"><img src="${backShirt}" alt="Back of the white T-shirt"></div>`;
}

const sizeUnits = { in: 'Inches', cm: 'Centimeters' };
let sizeUnit = 'in';

function sizeGuideRows() {
  return product.sizes.map(size => {
    const { length, shoulder, chest, sleeve } = size[sizeUnit];
    const cells = [length, shoulder, chest, sleeve].map(value =>
      `<td>${sizeUnit === 'in' ? value.toFixed(2) : value}</td>`).join('');
    return `<tr><th scope="row">${size.id}</th>${cells}</tr>`;
  }).join('');
}

function sizeGuideChart() {
  if (!product.sizes.length || !product.sizes.every(size => size.in && size.cm)) return '';
  return `<div class="size-chart">
    <fieldset class="size-units" aria-label="Measurement unit">
      <div class="segments">${Object.entries(sizeUnits).map(([unit, label]) =>
        `<label><input type="radio" name="size-unit" value="${unit}" ${unit === sizeUnit ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
    </fieldset>
    <table aria-label="Garment measurements in ${sizeUnits[sizeUnit].toLowerCase()}">
      <thead><tr><th scope="col">Size</th><th scope="col">Length</th><th scope="col">Shoulder</th><th scope="col">Chest</th><th scope="col">Sleeve length</th></tr></thead>
      <tbody>${sizeGuideRows()}</tbody>
    </table>
    <p class="fine">Actual measurements may vary by 1–3 cm (0.4–1.2 in).</p>
  </div>`;
}

function reviewView(item, editing) {
  return `<div class="studio-grid review-grid">
    <div class="review-preview">
      <div class="preview-stage tee-stage">
        <div id="shirt-front" data-front>${tee(item, true)}</div>
        <div id="shirt-back" data-back hidden>${teeBack()}</div>
        ${action(zoomIcon, 'zoom-tee', 'tee-zoom-button', 'aria-label="Zoom in" aria-controls="shirt-front shirt-back"')}
        ${action(chevron, 'flip-tee', 'mockup-toggle', 'aria-controls="shirt-front shirt-back" aria-label="Show back of T-shirt"')}
      </div>
      ${link(pencilIcon + ' Edit photo', createUrl(2), 'text-link photo-action')}
    </div>
    <section class="studio-controls">
      <p class="eyebrow">STEP 03 / 03</p><h1>Your Pawlaroid Tee</h1>
      ${designDemo ? '<p>Preview your framed photo on a virtual tee.</p>' : `<div class="price-batch">
        <p class="product-price">${money()}</p>
        <div class="batch-progress">
          <label for="batch-progress"><span data-batch-count>${batchCount.toLocaleString('en-US')}</span> out of ${product.batch.total.toLocaleString('en-US')} join this batch round!</label>
          <progress id="batch-progress" value="${Math.min(batchCount, product.batch.total)}" max="${product.batch.total}"></progress>
        </div>
      </div>
      <fieldset><legend>Select size</legend><div class="sizes">
        ${product.sizes.map(size => `<label><input type="radio" name="size" value="${size.id}" ${size.id === item.size ? 'checked' : ''}><span>${size.id}</span></label>`).join('')}
      </div></fieldset>
      <div class="actions">${action((editing ? 'update in cart' : 'Save to cart') + ' ' + arrow, 'save-item', 'button primary', 'id="save-item" disabled')}
      </div>`}
      <details class="size-guide"><summary>Size guide</summary>
        ${sizeGuideChart()}
        ${designDemo ? '' : link('Fit and care instructions', policyUrl('size-care-guide'), 'fine')}
      </details>
    </section>
  </div>`;
}

function creation() {
  const item = design();
  const step = currentStep();
  return `<main id="main" tabindex="-1" class="shell studio${step === 1 ? ' studio-upload' : ''}">
    ${progress(step, item.source ? Math.max(step, item.step) : 1)}
    ${step === 1 ? uploadView() : step === 2 ? cropView(item) : reviewView(item, !!state.edits[editId()])}
    ${route().pathname === '/' ? `<a class="text-link product-details-link" href="${productPath}">${productDetailsLabel}</a>` : ''}
  </main>`;
}

function currentStep() {
  if (route().pathname === '/') return 1;
  const item = design();
  const requested = Number(route().searchParams.get('step')) || item.step;
  return item.source && [1, 2, 3].includes(requested) ? requested : item.source ? item.step : 1;
}

const hasAcknowledgedPolicies = () => acknowledgment?.cart === state.cart;

const subtotal = items => items.reduce((sum, item) => sum + product.price * item.quantity, 0);

function orderTotals(itemsSubtotal, shipping) {
  return `<dl class="order-totals">
    <div><dt>Subtotal</dt><dd>${money(itemsSubtotal)}</dd></div>
    ${shipping === undefined ? '' : `<div><dt>U.S. shipping</dt><dd>${shipping === 0 ? 'Free' : money(shipping)}</dd></div>
    <div class="order-total-final"><dt>Total before tax</dt><dd>${money(itemsSubtotal + shipping)}</dd></div>`}
  </dl>`;
}

const paymentBadges = [
  ['apple_pay', 'Apple Pay'],
  ['diners_club', 'Diners Club'],
  ['discover', 'Discover'],
  ['google_pay', 'Google Pay'],
  ['jcb', 'JCB'],
  ['master', 'Mastercard'],
  ['visa', 'Visa'],
];

function bagDrawerContent() {
  return `<div class="bag-drawer-layout">
    <header class="bag-drawer-header">
      <h2 id="bag-drawer-title">Your bag</h2>
      ${action('×', 'close-dialog', 'bag-drawer-close', 'aria-label="Close bag"')}
    </header>
    <div class="bag-drawer-content">
      ${state.cart.length ? `<ul>${state.cart.map(item => `<li>
        ${tee(item)}
        <div><strong>${product.name}</strong><p>${product.color} · Size ${item.size} · Qty ${item.quantity}</p></div>
        <span>${money(product.price * item.quantity)}</span>
      </li>`).join('')}</ul>` : '<p>Your bag is empty.</p>'}
    </div>
    <div class="bag-drawer-actions">
      ${state.cart.length ? `${orderTotals(subtotal(state.cart))}
        <p class="fine muted">${shippingCheckoutNote()}</p>` : ''}
      ${link('Go to cart ' + arrow, '/cart', 'button primary')}
      <ul class="payment-badges" aria-label="Payment method icons">
        ${paymentBadges.map(([file, name]) => `<li><img src="/assets/payment/${file}.svg" alt="${name}" width="38" height="24"></li>`).join('')}
      </ul>
    </div>
  </div>`;
}

function cart() {
  if (!state.cart.length) return `<main id="main" tabindex="-1" class="shell empty"><p class="eyebrow">YOUR BAG</p><h1>Your bag is empty.</h1><p>Turn a favorite pet photo into your first Pawlaroid tee.</p>${link('Create a shirt ' + arrow, createUrl(state.draft.step, null), 'button primary')}</main>`;
  return `<main id="main" tabindex="-1" class="shell">
    <div class="cart-grid">
      <div class="cart-heading">
        <h1 class="eyebrow bag-heading">YOUR BAG</h1>
        ${action('<svg class="add-shirt-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"><circle cx="10" cy="10" r="9"/><path d="M6 10h8m-4-4v8" stroke-width="1.5" stroke-linecap="round"/></svg> Make another shirt', 'new', 'button add-shirt')}
      </div>
      <ul class="cart-lines">
      ${state.cart.map(item => `<li class="cart-item" data-item="${item.id}">
        ${tee(item)}
        <div class="line-details"><h2>${product.name}</h2>
          <p class="line-configuration">${product.color} · Size ${item.size} · ${item.orientation === 'horizontal' ? 'Horizontal' : 'Vertical'}</p>
          <p>${money()}/ea</p>
          <div class="line-actions">
            <label>Qty <select data-qty aria-label="Quantity for ${item.orientation} shirt, size ${item.size}">
            ${Array.from({ length: product.maxQuantity }, (_, index) => `<option ${index + 1 === item.quantity ? 'selected' : ''}>${index + 1}</option>`).join('')}
            </select></label>
            ${action('Edit', 'edit', 'text-link')}${action('Remove', 'remove', 'text-link')}
            ${action('Preview', 'preview-item', 'text-link', `aria-haspopup="dialog" aria-controls="preview-${item.id}"`)}
          </div>
        </div>
        <strong class="line-total">${money(item.quantity * product.price)}</strong>
        <dialog class="cart-preview" id="preview-${item.id}" aria-label="Shirt preview">
          ${action("×", "close-dialog", "preview-close", 'aria-label="Close preview"')}
          <figure data-front><div class="cart-preview-stage">${tee(item)}</div><figcaption>Front</figcaption></figure>
          <figure data-back hidden><div class="cart-preview-stage">${teeBack()}</div><figcaption>Back</figcaption></figure>
          ${action(chevron, 'flip-tee', 'mockup-toggle', 'aria-label="Show back of T-shirt"')}
        </dialog>
      </li>`).join('')}
    </ul>
    <aside class="summary"><h2>Order summary</h2>
      ${orderTotals(subtotal(state.cart))}
      <p class="fine muted">${checkoutUnavailable() ? 'Online checkout is coming soon.' : shippingCheckoutNote()}</p>
      ${checkoutConfig?.checkoutMode === 'test' ? '<p class="fine">Stripe test mode. No real payment is collected.</p>' : ''}
      <div class="checkout-policies">
        <label class="policy-acknowledgment">
          <input type="checkbox" id="policy-acknowledgment" ${hasAcknowledgedPolicies() ? 'checked' : ''} ${policyContent ? '' : 'disabled'}>
          <span>I agree to the ${link('Terms &amp; Conditions', policyUrl('terms-and-conditions'))} and acknowledge the ${link('sales policy', policyUrl('returns-refunds'))}.</span>
        </label>
        ${policyContent ? '' : '<p role="status">Policies are temporarily unavailable.</p>' + action('Retry policies', 'retry-policies', 'text-link')}
      </div>
      ${action('Checkout ' + arrow, 'checkout', 'button primary', `id="cart-checkout" ${!checkoutUnavailable() && hasAcknowledgedPolicies() ? '' : 'disabled'}`)}
      <p id="checkout-status" class="fine checkout-status" role="status"></p>
    </aside></div>
  </main>`;
}

function checkout() {
  return `<main id="main" tabindex="-1" class="shell narrow">
    <p class="eyebrow">PROTOTYPE · SIMULATED CHECKOUT</p><h1>Simulated checkout</h1>
    <p>This demo creates a local order reference. No payment, contact, or shipping information is collected.</p>
    ${storesOrderFiles() ? '<p>The original photo, print file, and tee preview are saved on the test server.</p>' : ''}
    ${orderTotals(subtotal(state.cart))}
    <div class="actions">${action('Place simulated order ' + arrow, 'confirm', 'button primary')}${link('Cancel and return to cart', '/cart', 'text-link')}</div>
  </main>`;
}

function receiptText(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function receiptView({ number, items, customer, subtotal, shipping, discount, tax, total, previews }) {
  return `<main id="main" tabindex="-1" class="shell receipt-page">
    <header class="receipt-heading"><h1>${total === 0 ? 'Order confirmed!' : 'Payment received!'}</h1>
      <p>Order number <strong>#${receiptText(number)}</strong></p></header>
    <div class="receipt-grid">
      <section class="receipt-panel" aria-labelledby="receipt-summary"><h2 id="receipt-summary">Order summary</h2>
        <ul class="receipt-items">${items.map((item, index) => {
          const preview = previews?.[index];
          const source = preview ? URL.createObjectURL(preview) : blankShirt;
          if (preview) urls.push(source);
          return `<li><img src="${source}" alt="${preview ? 'Your customized tee' : 'White tee'}" width="120" height="120">
            <div><h3>${product.name}</h3><p>${receiptText(item.color)} · Size ${receiptText(item.size)} · ${item.orientation === 'vertical' ? 'Vertical' : 'Horizontal'}</p>
            <p>${money(item.unitPrice)}/ea${item.quantity > 1 ? ` · Qty ${receiptText(item.quantity)}` : ''}</p></div>
            <strong>${money(item.unitPrice * item.quantity)}</strong></li>`;
        }).join('')}</ul>
        <dl class="receipt-totals">
          <div><dt>Subtotal</dt><dd>${money(subtotal)}</dd></div>
          ${discount > 0 ? `<div><dt>Discount</dt><dd>−${money(discount)}</dd></div>` : ''}
          <div><dt>Shipping</dt><dd>${shipping === 0 ? 'Free' : money(shipping)}</dd></div>
          <div><dt>Tax</dt><dd>${tax === null ? 'Included' : money(tax)}</dd></div>
          <div class="receipt-total"><dt>Order total</dt><dd>${money(total)}</dd></div>
        </dl>
      </section>
      <div class="receipt-customer">
        <section class="receipt-panel" aria-labelledby="receipt-customer"><h2 id="receipt-customer">Customer</h2>
          <dl class="receipt-contact">${[['Name', customer.name], ['Address', customer.address], ['Email', customer.email], ['Phone', customer.phone]]
            .filter(([, value]) => value).map(([label, value]) => `<div><dt>${label}</dt><dd>${receiptText(value)}</dd></div>`).join('')}</dl>
          <p>We’ll process your order within one business day and email you when it ships.</p>
          <p>Please allow at least two weeks for personalization and delivery. If you have any questions, email <a href="mailto:hey.pawlaroid@gmail.com">hey.pawlaroid@gmail.com</a>.</p>
        </section>
        ${link('Back to Pawlaroid', '/', 'button primary', 'data-restart')}
      </div>
    </div>
  </main>`;
}

function success() {
  if (paymentReference()) {
    const order = stripeOrder?.id === paymentReference() ? stripeOrder : null;
    if (order?.receipt) return receiptView(order.receipt);
    return `<main id="main" tabindex="-1" class="shell narrow">
      <h1>${order?.paid ? 'Payment received' : order?.error ? 'Order status unavailable' : 'Confirming your payment'}</h1>
      <p>${order?.paid ? 'Your Pawlaroid order reference is <strong>' + order.id.match(/.{1,16}/g).join('<wbr>') + '</strong>.'
        : 'If you completed checkout, check the status again before attempting another payment.'}</p>
      ${order?.paid ? link('Back to Pawlaroid', '/', 'button primary') : action('Check payment status', 'payment-status', 'button primary')}
    </main>`;
  }
  const order = state.order;
  if (!order) return `<main id="main" tabindex="-1" class="shell narrow"><h1>No simulated order yet.</h1>${link('Back to cart', '/cart', 'button primary')}</main>`;
  return `<main id="main" tabindex="-1" class="shell narrow">
    <p class="eyebrow">PROTOTYPE · ORDER COMPLETE</p><h1>Simulated order placed.</h1>
    <p>Order reference <strong>${order.id}</strong>. ${order.archiveId ? 'The original photo, print file, and tee preview were saved on the test server.' : 'This demo order stays in this browser.'}</p>
    <ul class="checkout-lines">${order.items.map(item => `<li><span>${product.name} · ${item.size} · ${item.orientation} × ${item.quantity}</span><strong>${money(item.unitPrice * item.quantity)}</strong></li>`).join('')}</ul>
    ${order.subtotal === undefined ? '' : orderTotals(order.subtotal, order.shipping)}
    ${link('Back to Pawlaroid', '/', 'button primary')}
  </main>`;
}

function policies() {
  if (designDemo) return `<main id="main" tabindex="-1" class="shell narrow">
    <h1>Photo privacy</h1>
    <p>The design demo processes your photo in your browser and saves your draft in this browser’s site data. It does not send your photo to Pawlaroid.</p>
    <p>To remove a saved draft and photo, clear site data for this website in your browser settings.</p>
  </main>`;
  const requestedId = route().hash.slice(1);
  const activeId = policyGroups.some(group => group.sections.some(section => section.id === requestedId))
    ? requestedId : 'customer-care';
  const section = policyContent?.sections[activeId];
  const group = customerCare.sections.some(({ id }) => id === activeId) ? customerCare : legal;
  return `<main id="main" tabindex="-1" class="shell policy-page">
    <h1>${group === legal ? 'Legal' : 'Policies &amp; contact'}</h1>
    <nav class="policy-navigation" aria-label="${group.title}"><ul>
      ${group.sections.map(({ id, title }) =>
        `<li><a data-route href="${policyUrl(id)}" ${id === activeId ? 'aria-current="page"' : ''}>${title}</a></li>`).join('')}
    </ul></nav>
    ${section ? `<section id="${activeId}" class="policy-section" tabindex="-1">
      ${section.html}${section.afterChart === null ? '' : sizeGuideChart() + section.afterChart}
    </section>` : '<p role="status">Policies are temporarily unavailable.</p>' + action('Retry policies', 'retry-policies', 'text-link')}
  </main>`;
}

const screens = { '/': creation, '/create': creation, '/cart': cart, '/checkout': checkout, '/shop/stripe': checkout, '/order/success': success, '/policies': policies,
  [productPath]: () => `<main id="main" tabindex="-1">${productSection()}</main>` };

function stopLandingIntro() {
  showLandingIntro = false;
  clearTimeout(introTimer);
}

function finishLandingIntro() {
  if (!showLandingIntro) return;
  const focusWasInIntro = document.querySelector('#main')?.contains(document.activeElement);
  stopLandingIntro();
  render(focusWasInIntro);
}

async function playLandingSlideshow(slideshow) {
  const [poster, ...frames] = slideshow.querySelectorAll('img');
  try {
    await poster.decode();
    if (!slideshow.isConnected) return;
    await Promise.all(frames.map(frame => {
      frame.src = frame.dataset.src;
      return frame.decode();
    }));
    if (slideshow.isConnected) slideshow.classList.add('is-playing');
  } catch {
    // Keep the poster visible if a slideshow frame cannot be decoded.
  }
}

function render(focus = false) {
  shirtZoom = null;
  teeGesture = null;
  cropGesture = null;
  const version = ++generation;
  bitmap?.close();
  bitmap = null;
  urls.forEach(url => URL.revokeObjectURL(url));
  urls = [];
  let pathname = route().pathname;
  if (designDemo && ['/cart', '/checkout', '/shop/stripe', '/order/success'].includes(pathname)) {
    history.replaceState({}, '', '/');
    pathname = '/';
  }
  if (['/checkout', '/shop/stripe'].includes(pathname) && (checkoutConfig?.checkoutMode !== 'demo' || !state.cart.length || !hasAcknowledgedPolicies())) {
    history.replaceState({}, '', '/cart');
    pathname = '/cart';
  }
  if (pathname === '/create' && editId() && !state.edits[editId()]) {
    history.replaceState({}, '', createUrl(state.draft.step, null));
  }
  const showLanding = pathname === '/' && (designDemo || showLandingIntro);
  app.classList.toggle('landing-page', showLanding);
  app.innerHTML = header() + (showLanding ? landing : screens[pathname] ?? creation)() + footer() +
    '<dialog id="bag-drawer" class="bag-drawer" aria-labelledby="bag-drawer-title"></dialog>' +
    '<div class="notification" id="notice" role="alert" hidden></div>';
  message(notice);
  if (pathname === '/cart' && stripeActive() && !document.head.querySelector('[data-stripe-preconnect]')) {
    const connection = document.createElement('link');
    connection.rel = 'preconnect';
    connection.href = 'https://checkout.stripe.com';
    connection.dataset.stripePreconnect = '';
    document.head.append(connection);
  }
  const batchProgress = app.querySelector('#batch-progress');
  if (batchProgress) {
    fetch('/api/checkout/batch-count').then(response => response.ok ? response.json() : null).then(result => {
      if (!Number.isSafeInteger(result?.count) || result.count < product.batch.startingCount) return;
      batchCount = Math.max(batchCount, result.count);
      if (batchProgress.isConnected) {
        batchProgress.value = Math.min(batchCount, batchProgress.max);
        app.querySelector('[data-batch-count]').textContent = batchCount.toLocaleString('en-US');
      }
    }).catch(() => {});
  }
  if (showLanding && designDemo && !reducedMotion.matches) {
    void playLandingSlideshow(app.querySelector('.hero-tees'));
  }
  if (showLanding && showLandingIntro) {
    const video = app.querySelector('.hero-video');
    const playbackRate = 1.3;
    video.defaultPlaybackRate = playbackRate;
    video.playbackRate = playbackRate;
    video.addEventListener('error', () => finishLandingIntro(), { once: true });
    const fadeOut = () => {
      video.removeEventListener('ended', fadeOut);
      clearTimeout(introTimer);
      if (!video.isConnected) return;
      if (!document.startViewTransition || reducedMotion.matches) {
        finishLandingIntro();
        return;
      }
      const root = document.documentElement;
      root.classList.add('intro-crossfade');
      const transition = document.startViewTransition(finishLandingIntro);
      const clearCrossfade = () => root.classList.remove('intro-crossfade');
      transition.finished.then(clearCrossfade, clearCrossfade);
    };
    video.addEventListener('ended', fadeOut, { once: true });
    clearTimeout(introTimer);
    introTimer = setTimeout(fadeOut, 3300 / playbackRate + 150);
  }
  const section = pathname === '/policies' ? document.getElementById(route().hash.slice(1)) : null;
  if (section?.classList.contains('policy-section')) {
    section.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } else if (focus) {
    document.querySelector('#main').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  if (pathname === '/create' && currentStep() > 1) {
    prepareArtwork(version, design());
  }
}

function message(text) {
  notice = text;
  const element = document.querySelector('#notice');
  if (!element) return;
  if (element.textContent !== text) element.textContent = text;
  element.hidden = !text;
}

async function prepareArtwork(version, item) {
  try {
    const decoded = await createImageBitmap(item.source.blob, { imageOrientation: 'from-image' });
    if (version !== generation) {
      decoded.close();
      return;
    }
    bitmap = decoded;
    refreshArtwork();
    document.querySelector('#artwork').hidden = false;
    document.querySelector('#developing-photo')?.remove();
    document.querySelector('[data-action="reset"]')?.removeAttribute('disabled');
    document.querySelector('#approve')?.removeAttribute('disabled');
    updateSaveButton();
  } catch {
    if (version === generation) {
      bitmap?.close();
      bitmap = null;
      document.querySelector('#developing-photo')?.remove();
      message('The preview could not be loaded. Choose the photo again.');
    }
  }
}

function refreshArtwork(sampleScale = 1) {
  const canvas = document.querySelector('#artwork');
  if (!bitmap || !canvas) return;
  const item = design();
  const slider = document.querySelector('#zoom');
  drawArtwork(canvas, bitmap, item, slider ? 150 : product.print.dpi, sampleScale);
  if (!slider) return;
  slider.value = item.crop.zoom;
  document.querySelector('#zoom-value').value = `${Number(item.crop.zoom.toFixed(2))}×`;
}

function setCrop(transform, sampleScale = 1) {
  const item = design();
  const { x, y, zoom } = cropFor(item.source, item.orientation, transform);
  item.crop = { x, y, zoom };
  refreshArtwork(sampleScale);
}

async function upload(file) {
  if (!file || busy) return;
  const version = generation;
  const status = document.querySelector('#upload-status');
  status.textContent = 'Opening your photo…';
  message('');
  busy = true;
  try {
    const source = await readPhoto(file);
    if (version !== generation) return;
    const item = design();
    Object.assign(item, { source, flashPreset: flashPresetVersion, orientation: source.width >= source.height ? 'horizontal' : 'vertical', crop: { ...centered }, step: 2 });
    storeDraft();
    navigate(createUrl(2));
  } catch (error) {
    if (version === generation) {
      status.textContent = '';
      message(error.message);
    }
  } finally {
    busy = false;
    const input = document.querySelector('#photo');
    if (input) input.value = '';
  }
}

function updateSaveButton() {
  const button = document.querySelector('#save-item');
  if (button) button.disabled = !bitmap || !product.sizes.some(size => size.id === design().size);
}

async function commit(next) {
  const saved = await persist(next, next.cart !== state.cart);
  state = next;
  return saved;
}

async function handleAction(name, id) {
  switch (name) {
    case 'reset':
      setCrop(centered);
      storeDraft();
      break;
    case 'approve':
      design().step = 3;
      storeDraft();
      navigate(createUrl(3));
      break;
    case 'new':
      await commit({ ...state, draft: emptyDesign() });
      navigate(createUrl(1, null));
      break;
    case 'edit': {
      const item = state.cart.find(entry => entry.id === id);
      if (!item) break;
      const { artwork, quantity, ...editable } = item;
      const edit = state.edits[id] ?? structuredClone({ ...editable, step: 3 });
      await commit({ ...state, edits: { ...state.edits, [id]: edit } });
      navigate(createUrl(edit.step, id));
      break;
    }
    case 'save-item': {
      const item = design();
      const editing = state.cart.find(entry => entry.id === editId());
      const artwork = await artworkBlob(item);
      const line = { ...item, artwork, revision: crypto.randomUUID(), frameVersion: product.frame.version, quantity: editing?.quantity ?? 1 };
      const cart = editing ? state.cart.map(entry => entry.id === editing.id ? line : entry) : [...state.cart, line];
      const edits = { ...state.edits };
      if (editing) delete edits[editing.id];
      await commit({ ...state, cart, edits, draft: editing ? state.draft : emptyDesign() });
      navigate('/cart');
      break;
    }
    case 'remove': {
      const edits = { ...state.edits };
      delete edits[id];
      await commit({ ...state, cart: state.cart.filter(item => item.id !== id), edits });
      render(true);
      break;
    }
    case 'checkout':
      if (!checkoutConfig) await refreshPolicies();
      if (!checkoutConfig || !hasAcknowledgedPolicies()) {
        render();
        message(checkoutConfig ? 'Review and acknowledge the current policies to continue.' : 'Could not reach checkout. Try again in a moment.');
        break;
      }
      if (!checkoutUnavailable() && hasAcknowledgedPolicies()) {
        if (stripeActive()) {
          const status = app.querySelector('#checkout-status');
          status.innerHTML = '<span class="checkout-spinner" aria-hidden="true"></span>Opening secure checkout…';
          try {
            await stripeCheckout();
          } catch (error) {
            status.replaceChildren();
            if (error.policyChanged) {
              acknowledgment = null;
              await refreshPolicies();
              render();
              message('Review and acknowledge the current policies to continue.');
            } else {
              message(error.message || 'Checkout is temporarily unavailable. Try again.');
            }
          }
        } else navigate('/shop/stripe');
      }
      break;
    case 'retry-policies':
      await refreshPolicies();
      render();
      app.querySelector('#policy-acknowledgment:not(:disabled), .policy-section, [data-action="retry-policies"]')?.focus();
      break;
    case 'payment-status':
      await checkStripeOrder();
      render(true);
      break;
    case 'confirm': {
      if (!state.cart.length || !hasAcknowledgedPolicies()) break;
      const itemsSubtotal = subtotal(state.cart);
      const order = {
        id: 'DEMO-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
        items: state.cart.map(item => ({ ...item, unitPrice: product.price })),
        subtotal: itemsSubtotal,
        policyAcknowledgment: { version: acknowledgment.version, acceptedAt: acknowledgment.acceptedAt },
      };
      if (storesOrderFiles()) {
        const key = 'pawlaroid-demo-order-attempt';
        const attempt = sessionStorage.getItem(key) ?? crypto.randomUUID();
        sessionStorage.setItem(key, attempt);
        try {
          Object.assign(order, await submitOrderFiles(attempt, '/api/checkout/demo-order'));
        } catch (error) {
          message(error.message || 'The order files could not be saved. Try again.');
          break;
        }
      }
      await commit({ ...state, cart: [], edits: {}, order });
      if (storesOrderFiles()) sessionStorage.removeItem('pawlaroid-demo-order-attempt');
      navigate('/order/success', true);
      break;
    }
  }
}

function previewBackdropAt(event) {
  const dialog = event.target;
  if (!dialog.matches('.cart-preview[open], .bag-drawer[open]')) return null;
  const bounds = dialog.getBoundingClientRect();
  const outside = event.clientX < bounds.left || event.clientX >= bounds.right
    || event.clientY < bounds.top || event.clientY >= bounds.bottom;
  return outside ? dialog : null;
}

let pressedPreviewBackdrop = null;

function flipTee(button) {
  const preview = button.parentElement;
  const front = preview.querySelector('[data-front]');
  const back = preview.querySelector('[data-back]');
  if (teeGesture?.stage === preview) {
    Object.assign(teeGesture, { x: 0, y: 0, scale: 1 });
    applyTeeZoom(teeGesture);
    teeGesture = null;
  }
  front.hidden = !front.hidden;
  back.hidden = !back.hidden;
  button.setAttribute('aria-label', front.hidden ? 'Show front of T-shirt' : 'Show back of T-shirt');
  button.classList.toggle('on-back', front.hidden);
  if (preview.matches('.tee-stage') && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const incoming = front.hidden ? back : front;
    incoming.animate(
      [{ transform: `translateX(${front.hidden ? '100%' : '-100%'})` }, { transform: 'translateX(0)' }],
      { duration: 280, easing: 'ease-out' },
    );
  }
}

app.addEventListener('pointerdown', event => {
  pressedPreviewBackdrop = previewBackdropAt(event);
});

app.addEventListener('click', async event => {
  const backdrop = previewBackdropAt(event);
  const dismissPreview = backdrop && backdrop === pressedPreviewBackdrop;
  pressedPreviewBackdrop = null;
  if (dismissPreview) {
    backdrop.close();
    return;
  }
  const anchor = event.target.closest('[data-route], a[href^="/policies#"]');
  if (anchor && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (!busy) {
      const path = anchor.getAttribute('href');
      if (anchor.hasAttribute('data-restart')) restartDesign(path);
      else navigate(path);
    }
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button || busy) return;
  if (button.dataset.action === 'open-bag') {
    finishLandingIntro();
    const drawer = app.querySelector('#bag-drawer');
    if (!drawer.firstElementChild) drawer.innerHTML = bagDrawerContent();
    drawer.showModal();
    return;
  }
  if (button.dataset.action === 'flip-tee') {
    flipTee(button);
    return;
  }
  if (button.dataset.action === 'zoom-tee') {
    const stage = button.closest('.tee-stage');
    toggleTeeZoom(getTeeGesture(stage.querySelector(':is([data-front], [data-back]):not([hidden]) .tee'), stage));
    return;
  }
  if (button.dataset.action === 'preview-item') {
    const preview = document.getElementById(button.getAttribute('aria-controls'));
    preview.showModal();
    return;
  }
  if (button.dataset.action === 'close-dialog') {
    button.closest('dialog').close();
    return;
  }
  busy = true;
  button.disabled = true;
  message('');
  try {
    await handleAction(button.dataset.action, button.closest('[data-item]')?.dataset.item);
  } catch {
    message('This change could not be completed. Try again.');
  } finally {
    button.disabled = false;
    busy = false;
  }
});

app.addEventListener('change', async ({ target }) => {
  if (busy) return;
  if (target.id === 'photo') await upload(target.files[0]);
  if (target.id === 'policy-acknowledgment' && policyContent) {
    acknowledgment = target.checked
      ? { cart: state.cart, version: policyContent.version, acceptedAt: new Date().toISOString() }
      : null;
    if (stripeActive() && acknowledgment) warmCheckout(state.cart, acknowledgment.version);
    app.querySelector('#cart-checkout').disabled = checkoutUnavailable() || !hasAcknowledgedPolicies();
  }
  if (target.name === 'orientation') {
    const item = design();
    item.orientation = target.value;
    setCrop(item.crop);
    storeDraft();
  }
  if (target.name === 'size-unit') {
    sizeUnit = target.value;
    app.querySelector('.size-chart table').setAttribute('aria-label', `Garment measurements in ${sizeUnits[sizeUnit].toLowerCase()}`);
    const rows = app.querySelector('.size-chart tbody');
    rows.innerHTML = sizeGuideRows();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rows.getAnimations().forEach(animation => animation.cancel());
      rows.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    }
  }
  if (target.name === 'size') {
    design().size = target.value;
    updateSaveButton();
    storeDraft();
  }
  if (target.matches('[data-qty]') && !busy) {
    const id = target.closest('[data-item]').dataset.item;
    busy = true;
    try {
      const quantity = Math.max(1, Math.min(product.maxQuantity, Number(target.value) || 1));
      await commit({ ...state, cart: state.cart.map(item => item.id === id ? { ...item, quantity } : item) });
    } catch {
      notice = 'Quantity could not be saved. Try again.';
    } finally {
      busy = false;
      render();
      document.querySelector(`[data-item="${id}"] [data-qty]`)?.focus();
    }
  }
});

app.addEventListener('input', ({ target }) => {
  if (!busy && target.id === 'zoom') setCrop({ ...design().crop, zoom: Number(target.value) }, 0.55);
});
app.addEventListener('change', ({ target }) => {
  if (target.id === 'zoom') {
    refreshArtwork();
    storeDraft();
  }
});

let shirtZoom = null;
let teeGesture = null;
let cropGesture = null;

const pointerPoint = event => ({ x: event.clientX, y: event.clientY });

function gestureMetrics(points) {
  const [first, second] = points.values();
  if (!second) return { ...first, distance: 0 };
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
  };
}

function getTeeGesture(shirt, stage) {
  if (teeGesture?.shirt !== shirt) {
    const bounds = shirt.getBoundingClientRect();
    teeGesture = { shirt, stage, bounds, points: new Map(), x: 0, y: 0, scale: 1 };
  }
  return teeGesture;
}

function applyTeeZoom({ shirt, stage, x, y, scale }) {
  stage.classList.toggle('is-pinched', scale > 1);
  stage.querySelector('.tee-zoom-button').setAttribute('aria-label', scale > 1 ? 'Zoom out' : 'Zoom in');
  shirt.style.transform = scale === 1 ? '' : `translate(${x}px, ${y}px) scale(${scale})`;
}

function toggleTeeZoom(gesture) {
  Object.assign(gesture, { x: 0, y: 0, scale: gesture.scale > 1 ? 1 : 2 });
  applyTeeZoom(gesture);
}

function startTeeGesture(shirt, stage, event) {
  const gesture = getTeeGesture(shirt, stage);
  if (gesture.points.size >= 2) return;
  if (!gesture.points.size) {
    gesture.swipeStart = pointerPoint(event);
    gesture.canSwipe = gesture.scale === 1;
    gesture.canTap = true;
  } else {
    gesture.canSwipe = false;
    gesture.canTap = false;
  }
  gesture.points.set(event.pointerId, pointerPoint(event));
  gesture.start = { ...gestureMetrics(gesture.points), offsetX: gesture.x, offsetY: gesture.y, scale: gesture.scale };
  shirt.setPointerCapture(event.pointerId);
}

function moveTeeGesture(event) {
  const gesture = teeGesture;
  if (!gesture?.points.has(event.pointerId)) return;
  gesture.points.set(event.pointerId, pointerPoint(event));
  const center = gestureMetrics(gesture.points);
  const { start, bounds } = gesture;
  if (Math.hypot(event.clientX - gesture.swipeStart.x, event.clientY - gesture.swipeStart.y) > 8) gesture.canTap = false;
  if (!center.distance && start.scale === 1) return;

  const scale = center.distance ? Math.max(1, Math.min(3, start.scale * center.distance / start.distance)) : start.scale;
  const ratio = scale / start.scale;
  const anchorX = start.x - bounds.left - bounds.width / 2;
  const anchorY = start.y - bounds.top - bounds.height / 2;
  const maxX = bounds.width * (scale - 1) / 2;
  const maxY = bounds.height * (scale - 1) / 2;
  gesture.x = Math.max(-maxX, Math.min(maxX, center.x - start.x + anchorX * (1 - ratio) + start.offsetX * ratio));
  gesture.y = Math.max(-maxY, Math.min(maxY, center.y - start.y + anchorY * (1 - ratio) + start.offsetY * ratio));
  gesture.scale = scale;
  applyTeeZoom(gesture);
}

function finishTeeGesture(event) {
  const gesture = teeGesture;
  if (!gesture?.points.delete(event.pointerId)) return;
  if (gesture.points.size) {
    gesture.start = { ...gestureMetrics(gesture.points), offsetX: gesture.x, offsetY: gesture.y, scale: gesture.scale };
    return;
  }
  if (event.type !== 'pointerup') return;
  const dx = event.clientX - gesture.swipeStart.x;
  const dy = event.clientY - gesture.swipeStart.y;
  if (gesture.canTap && Math.hypot(dx, dy) <= 8) {
    toggleTeeZoom(gesture);
    return;
  }
  if (!gesture.canSwipe) return;
  if (Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(dy) * 1.3) return;
  if ((dx < 0) === !gesture.stage.querySelector('[data-front]').hidden) {
    flipTee(gesture.stage.querySelector('[data-action="flip-tee"]'));
  }
}

function positionShirtZoom(event) {
  const { shirt, bounds } = shirtZoom;
  const x = Math.max(0, Math.min(100, (event.clientX - bounds.left) / bounds.width * 100));
  const y = Math.max(0, Math.min(100, (event.clientY - bounds.top) / bounds.height * 100));
  shirt.style.transformOrigin = `${x}% ${y}%`;
}

app.addEventListener('pointerdown', event => {
  const shirt = event.target.closest('.tee-stage .tee, .cart-preview-stage .tee');
  if (!shirt || event.button !== 0 || shirtZoom) return;
  const reviewStage = shirt.closest('.tee-stage');
  if (reviewStage && mobileLayout.matches && event.pointerType === 'touch') {
    startTeeGesture(shirt, reviewStage, event);
    return;
  }
  event.preventDefault();
  shirtZoom = { shirt, bounds: shirt.getBoundingClientRect(), pointerId: event.pointerId };
  positionShirtZoom(event);
  shirt.classList.add('is-zoomed');
  shirt.setPointerCapture(event.pointerId);
});

app.addEventListener('pointermove', event => {
  moveTeeGesture(event);
  if (shirtZoom?.pointerId === event.pointerId) positionShirtZoom(event);
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  app.addEventListener(type, event => {
    finishTeeGesture(event);
    if (shirtZoom?.pointerId !== event.pointerId) return;
    shirtZoom.shirt.classList.remove('is-zoomed');
    shirtZoom = null;
  });
}

function startCropGesture(gesture) {
  const { source, orientation, crop: transform } = design();
  const crop = cropFor(source, orientation, transform);
  gesture.start = { ...gestureMetrics(gesture.points), crop };
}

app.addEventListener('pointerdown', event => {
  if (!event.target.matches('.crop-preview') || !bitmap || event.button !== 0) return;
  const canvas = event.target;
  if (cropGesture?.canvas !== canvas) cropGesture = { canvas, points: new Map() };
  if (cropGesture.points.size >= 2) return;
  cropGesture.points.set(event.pointerId, pointerPoint(event));
  startCropGesture(cropGesture);
  canvas.setPointerCapture(event.pointerId);
});
app.addEventListener('pointermove', event => {
  const gesture = cropGesture;
  if (!gesture?.points.has(event.pointerId)) return;
  gesture.points.set(event.pointerId, pointerPoint(event));
  const center = gestureMetrics(gesture.points);
  const { start, canvas } = gesture;
  const { source, orientation } = design();
  const frame = frameFor(orientation);
  const bounds = canvas.getBoundingClientRect();
  const width = bounds.width * frame.photoWidth / frame.width;
  const height = bounds.height * frame.photoHeight / frame.height;
  const pictureX = bounds.left + bounds.width * frame.side / frame.width + width / 2;
  const pictureY = bounds.top + bounds.height * frame.top / frame.height + height / 2;
  const zoom = center.distance ? start.crop.zoom * center.distance / start.distance : start.crop.zoom;
  const next = cropFor(source, orientation, { ...start.crop, zoom });
  setCrop({
    zoom: next.zoom,
    x: start.crop.x + ((start.x - pictureX) * start.crop.width - (center.x - pictureX) * next.width) / width,
    y: start.crop.y + ((start.y - pictureY) * start.crop.height - (center.y - pictureY) * next.height) / height,
  }, 0.55);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  app.addEventListener(type, event => {
    if (!cropGesture?.points.delete(event.pointerId)) return;
    if (cropGesture.points.size) {
      startCropGesture(cropGesture);
      return;
    }
    cropGesture = null;
    refreshArtwork();
    storeDraft();
  });
}
app.addEventListener('keydown', event => {
  if (!event.target.matches('.crop-preview') || !bitmap) return;
  const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!offset) return;
  event.preventDefault();
  const crop = design().crop;
  setCrop({ ...crop, x: crop.x + offset[0] * 0.025, y: crop.y + offset[1] * 0.025 });
  storeDraft();
});

for (const type of ['dragover', 'dragleave', 'drop']) {
  app.addEventListener(type, event => {
    const zone = event.target.closest('[data-drop]');
    if (!zone) return;
    event.preventDefault();
    if (mobileLayout.matches) return;
    zone.classList.toggle('dragging', type === 'dragover');
    if (type === 'drop') upload(event.dataTransfer.files[0]);
  });
}

window.addEventListener('popstate', () => {
  stopLandingIntro();
  render(true);
});
reducedMotion.addEventListener('change', event => {
  if (event.matches) finishLandingIntro();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) app.querySelector('#checkout-status')?.replaceChildren();
});
const reloadedEditor = route().pathname === '/create' && performance.getEntriesByType('navigation')[0]?.type === 'reload';
if (reloadedEditor) restartDesign(createUrl(1, null), true);
else {
  if (!designDemo && route().pathname === '/' && state.draft.source) {
    state = { ...state, draft: emptyDesign() };
    storeDraft();
  }
  render();
}
if (route().pathname === '/order/success' && paymentReference()) {
  const id = paymentReference();
  const stillOnReceipt = () => route().pathname === '/order/success' && paymentReference() === id;
  for (let retry = 0; retry < 4 && stillOnReceipt(); retry++) {
    await checkStripeOrder();
    if (stillOnReceipt()) render();
    if (stripeOrder?.paid || stripeOrder?.error) break;
    if (retry < 3) await new Promise(resolve => setTimeout(resolve, 1500));
  }
}
