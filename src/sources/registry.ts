import type { BookSourceConnector } from './types';
import { wikisourceConnector } from './wikisourceConnector';

export const DEFAULT_BOOK_SOURCE_ID = wikisourceConnector.id;

const REGISTERED_SOURCES: BookSourceConnector[] = [wikisourceConnector];

export function getBookSources(): BookSourceConnector[] {
  return REGISTERED_SOURCES;
}

export function getBookSource(id: string): BookSourceConnector {
  return (
    REGISTERED_SOURCES.find((source) => source.id === id) || wikisourceConnector
  );
}
