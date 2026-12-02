import { handleWebClipperExtract } from '../../../shared/webClipper.js';

export async function onRequest(context) {
  return handleWebClipperExtract(context.request, 'cloudflare-pages-functions');
}
