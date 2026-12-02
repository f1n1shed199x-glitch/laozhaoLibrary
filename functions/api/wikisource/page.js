import { handleWikisourcePage } from '../../../shared/wikisourceProxy.js';

export async function onRequest(context) {
  return handleWikisourcePage(context.request, 'cloudflare-pages-functions');
}
