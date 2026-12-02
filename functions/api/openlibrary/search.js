import { handleOpenLibrarySearch } from '../../../shared/openLibraryProxy.js';

export async function onRequest(context) {
  return handleOpenLibrarySearch(context.request, 'cloudflare-pages-functions');
}
