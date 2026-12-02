import { handleWikisourceBook } from '../../../shared/wikisourceProxy.js';

export async function onRequest(context) {
  return handleWikisourceBook(context.request, 'cloudflare-pages-functions');
}
