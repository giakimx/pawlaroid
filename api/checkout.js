import { loadPolicyContent } from '../legal/render.mjs';
import { calculatesTax, checkoutMode, checkoutRequest, directArtworkUploads, storesOrderFiles } from '../stripe-checkout.mjs';

const policies = loadPolicyContent();

export default async function checkout(request, response) {
  const url = new URL(request.url, 'http://localhost');
  const policyContent = await policies;
  const route = url.searchParams.get('checkoutRoute');
  if (request.method === 'GET' && (url.pathname === '/policy-content.json' || route === 'config')) {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ ...policyContent, checkoutMode, calculatesTax, storesOrderFiles, directArtworkUploads }));
    return;
  }
  if (url.pathname === '/api/checkout' && route) url.pathname = '/api/checkout/' + route;
  await checkoutRequest(request, response, url, policyContent.version);
}
