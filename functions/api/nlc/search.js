import { handleNlcSearch } from '../../../shared/nlcProxy.js';

export async function onRequest(context) {
  return handleNlcSearch(context.request, 'cloudflare-pages-functions');
}
