import { handleWebBrowseRequest } from '../../../shared/webBrowserHelper.js';

export async function onRequestGet(context) {
  return handleWebBrowseRequest(context.request, 'cloudflare-pages-functions');
}

export async function onRequestPost(context) {
  return handleWebBrowseRequest(context.request, 'cloudflare-pages-functions');
}
