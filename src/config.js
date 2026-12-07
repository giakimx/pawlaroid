export const product = {
  name: 'The Pawlaroid Tee',
  price: 3500,
  currency: 'USD',
  shipping: { country: 'US', flatRate: 399, freeOver: 10000 },
  color: 'White',
  sizes: [
    { id: 'S', in: { length: 26.57, shoulder: 18.90, chest: 19.68, sleeve: 8.46 }, cm: { length: 67.5, shoulder: 48, chest: 50, sleeve: 21.5 } },
    { id: 'M', in: { length: 27.36, shoulder: 19.88, chest: 20.67, sleeve: 8.66 }, cm: { length: 69.5, shoulder: 50.5, chest: 52.5, sleeve: 22 } },
    { id: 'L', in: { length: 28.35, shoulder: 20.87, chest: 21.65, sleeve: 8.86 }, cm: { length: 72, shoulder: 53, chest: 55, sleeve: 22.5 } },
    { id: 'XL', in: { length: 29.33, shoulder: 21.85, chest: 22.64, sleeve: 9.06 }, cm: { length: 74.5, shoulder: 55.5, chest: 57.5, sleeve: 23 } },
    { id: '2XL', in: { length: 30.12, shoulder: 22.83, chest: 23.62, sleeve: 9.25 }, cm: { length: 76.5, shoulder: 58, chest: 60, sleeve: 23.5 } },
    { id: '3XL', in: { length: 30.71, shoulder: 23.82, chest: 24.61, sleeve: 9.45 }, cm: { length: 78, shoulder: 60.5, chest: 62.5, sleeve: 24 } },
  ],
  maxQuantity: 10,
  batch: { joined: 713, total: 1000 },
  frame: { version: 'prototype-1', side: 0.055, top: 0.055, bottom: 0.16, color: '#fff' },
  print: { width: 4, height: 4, dpi: 300 },
  mockup: { version: 'prototype-1', x: 0.5, y: 0.340, width: 0.14, height: 0.14 },
  upload: { bytes: 15 * 1024 * 1024, pixels: 40_000_000, edge: 12000 },
  maxZoom: 4,
};

const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: product.currency });
export const money = (cents = product.price) => formatter.format(cents / 100);
export const shippingFor = subtotal => subtotal > 0 && subtotal <= product.shipping.freeOver ? product.shipping.flatRate : 0;
