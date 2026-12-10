import { money, product } from './config.js';
import { policyUrl } from './policies.js';

export const productDescription = 'Your pet photo in a Polaroid-style frame, printed on a regular-fit white T-shirt made from 100% cotton.';
export const productPath = '/products/the-pawlaroid-tee';
export const productDetailsLabel = `See product details · ${money().replace(/\.00$/, '')}`;
export const productImages = [
  ['black-dog', 'Black dog in a horizontal frame on a white Pawlaroid tee', 1027],
  ['puppy', 'Puppy in a horizontal frame on a white Pawlaroid tee', 1026],
  ['cat-and-dog', 'Cat and dog in a vertical frame on a white Pawlaroid tee', 1027],
  ['cat-owner', 'Person holding a cat in a vertical frame on a white Pawlaroid tee', 1027],
  ['terrier', 'Terrier in a vertical frame on a white Pawlaroid tee', 1026],
  ['parakeet', 'Parakeet in a horizontal frame on a white Pawlaroid tee', 1027],
].map(([name, alt, height]) => ({ path: `/assets/product/pawlaroid-tee-${name}.jpg`, alt, height }));

export function productSection() {
  return `<section id="the-pawlaroid-tee" class="shell product-section" aria-labelledby="product-title">
    <div class="product-information">
      <h1 id="product-title">${product.name}</h1>
      <p class="product-price">${money()}</p>
      <p>Make an aesthetic polaroid-style t-shirt from your camera roll, easy. A regular-fit essential tee made with 100% cotton.</p>
      <dl class="product-specs">
        <div><dt>Fit</dt><dd>Regular · White · ${product.sizes[0].id}–${product.sizes.at(-1).id}</dd></div>
        <div><dt>Fabric</dt><dd>100% cotton</dd></div>
        <div><dt>Delivery</dt><dd>Estimated 2+ weeks · Made to order</dd></div>
      </dl>
      <ul class="product-policies">
        <li><a data-route href="${policyUrl('size-care-guide')}">Size &amp; care guide</a></li>
        <li><a data-route href="${policyUrl('shipping-delivery')}">Shipping &amp; delivery</a></li>
        <li><a data-route href="${policyUrl('returns-refunds')}">Personalized order policy</a></li>
      </ul>
      <a class="button primary" data-route data-restart href="/create?step=1">Customize your tee</a>
    </div>
    <div class="product-gallery" aria-label="Examples of framed pet photos on Pawlaroid tees">
      ${productImages.map(({ path, alt, height }) => `<a href="${path}"><img src="${path}" alt="${alt}" width="1200" height="${height}" loading="lazy" decoding="async"></a>`).join('')}
    </div>
  </section>`;
}
