import { handleNlcDetail } from '../../../shared/nlcProxy.js';

export async function onRequest(context) {
  return handleNlcDetail(context.request, 'cloudflare-pages-functions');
}
