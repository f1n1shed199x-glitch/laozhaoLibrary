import { handleOpenLibraryWork } from '../../../shared/openLibraryProxy.js';

export async function onRequest(context) {
  return handleOpenLibraryWork(context.request, 'cloudflare-pages-functions');
}
