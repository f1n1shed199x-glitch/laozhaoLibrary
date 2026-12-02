import { handleTranslateRequest } from '../../shared/translateProxy.js';

export async function onRequestGet(context) {
  return handleTranslateRequest(context.request, context.env);
}

export async function onRequestPost(context) {
  return handleTranslateRequest(context.request, context.env);
}
