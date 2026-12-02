import { handleTtsRequest } from '../../shared/ttsProxy.js';

export async function onRequestGet(context) {
  return handleTtsRequest(context.request, context.env);
}

export async function onRequestPost(context) {
  return handleTtsRequest(context.request, context.env);
}
