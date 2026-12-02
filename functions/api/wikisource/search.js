import { handleWikisourceSearch } from '../../../shared/wikisourceProxy.js';

export async function onRequest(context) {
  return handleWikisourceSearch(context.request, 'cloudflare-pages-functions');
}
