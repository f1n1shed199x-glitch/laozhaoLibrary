import { handleHealthRequest } from '../../shared/wikisourceProxy.js';

export async function onRequest(context) {
  return handleHealthRequest(context.request, 'cloudflare-pages-functions');
}
