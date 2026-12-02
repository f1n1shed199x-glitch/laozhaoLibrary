import { handleWebSearch } from '../../../shared/webSearchProxy.js';

export async function onRequestGet(context) {
  return handleWebSearch(context.request, 'cloudflare-pages-functions');
}
