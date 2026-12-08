import { posix } from 'node:path';
import { designNumber, maxArtworkBytes } from './order-artwork.mjs';
import { mapCheckoutLines } from './src/checkout-batches.js';

export const fulfillmentSheetFilename = 'fulfillment-sheet.html';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export async function saveFulfillmentSheet(storage, folder, orderNumber, items) {
  const path = `${folder}/${fulfillmentSheetFilename}`;
  if (await storage.has(path)) return;

  const rows = await mapCheckoutLines(items, async (item, index) => {
    const preview = await storage.read(item.preview.path, maxArtworkBytes('preview'));
    const design = `Design ${designNumber(index)}`;
    if (!preview) throw new Error(`Missing archived preview for ${design}`);
    const orientation = item.orientation === 'vertical' ? 'Vertical' : 'Horizontal';
    return `<tr>
      <th scope="row">${design}</th>
      <td><img width="112" height="112" alt="${design} tee preview" src="data:image/png;base64,${preview.toString('base64')}"></td>
      <td>${escapeHtml(item.size)}</td>
      <td>${orientation}</td>
      <td class="quantity">${item.quantity}</td>
      <td><code>${escapeHtml(posix.basename(item.print.path))}</code></td>
    </tr>`;
  });
  const units = items.reduce((sum, item) => sum + item.quantity, 0);
  await storage.writeOnce(path, `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Pawlaroid fulfillment sheet · ${escapeHtml(orderNumber)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.5 Arial, sans-serif; color: #191815; background: #fff; }
    main { max-width: 960px; margin: 0 auto; padding: 36px 24px; }
    h1 { font-weight: 400; font-size: clamp(27px, 5vw, 42px); line-height: 1.15; letter-spacing: -.04em; margin: 0 0 8px; }
    p { margin: 0 0 24px; color: #5e5550; }
    p strong { color: #191815; }
    .table { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; text-align: left; }
    th, td { border-bottom: 1px solid #d8d8d8; padding: 12px; }
    thead { background: #f2f2f2; }
    th { white-space: nowrap; }
    td img { display: block; object-fit: contain; }
    .quantity { font-weight: 700; }
    @media print { main { padding: 0; } tr { break-inside: avoid; } }
  </style>
</head>
<body>
  <main>
    <h1>Pawlaroid fulfillment sheet</h1>
    <p>Order <strong>#${escapeHtml(orderNumber)}</strong> · ${units} ${units === 1 ? 'tee' : 'tees'} · ${items.length} ${items.length === 1 ? 'design' : 'designs'}</p>
    <div class="table"><table aria-label="Designs to print">
      <thead><tr><th scope="col">Design</th><th scope="col">Tee preview</th><th scope="col">Size</th><th scope="col">Orientation</th><th scope="col">Qty</th><th scope="col">Print file</th></tr></thead>
      <tbody>${rows.join('\n')}</tbody>
    </table></div>
  </main>
</body>
</html>`);
}
