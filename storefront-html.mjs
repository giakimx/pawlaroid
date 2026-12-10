import { product } from './src/config.js';
import { productDescription, productDetailsLabel, productImages, productPath, productSection } from './src/storefront-product.js';

const homeUrl = 'https://pawlaroid.co/';
const productUrl = new URL(productPath, homeUrl).href;
const loadingMain = '<main id="main" class="shell"><p>Loading Pawlaroid…</p></main>';

export function storefrontHome(page) {
  return page.replace('<!-- homepage metadata -->', `<link rel="canonical" href="${homeUrl}">`)
    .replace(loadingMain, `<main id="main" class="shell"><h1>Custom Pet Photo T-Shirt</h1>
      <p>${productDescription}</p><a class="text-link product-details-link" href="${productPath}">${productDetailsLabel}</a></main>`);
}

export function storefrontProduct(page) {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${productUrl}#the-pawlaroid-tee`,
    name: product.name,
    description: productDescription,
    image: productImages.map(({ path }) => new URL(path, homeUrl).href),
    brand: { '@type': 'Brand', name: 'Pawlaroid' },
    material: '100% cotton',
    color: product.color,
    offers: {
      '@type': 'Offer',
      url: productUrl,
      price: (product.price / 100).toFixed(2),
      priceCurrency: product.currency,
      availability: 'https://schema.org/InStock',
      itemCondition: 'https://schema.org/NewCondition',
    },
  };
  const metadata = `<link rel="canonical" href="${productUrl}">\n  <script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>`;
  return page.replace('<!-- homepage metadata -->', metadata)
    .replace('<title>Custom Pet Photo T-Shirt | Pawlaroid</title>', '<title>The Pawlaroid Tee | Custom Pet Photo T-Shirt</title>')
    .replace(`<meta property="og:url" content="${homeUrl}">`, `<meta property="og:url" content="${productUrl}">`)
    .replace(loadingMain,
      `<main id="main">${productSection()}</main>`);
}

export const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${homeUrl}</loc></url>\n  <url><loc>${productUrl}</loc></url>\n</urlset>\n`;
export const robots = `User-agent: *\nAllow: /\nSitemap: ${homeUrl}sitemap.xml\n`;
