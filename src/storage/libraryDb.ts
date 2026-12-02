import type {
  LibraryStorageStats,
  LocalBookRecord,
  LocalChapterMeta,
  LocalChapterRecord,
  LocalCoverRecord,
  LocalFileRecord,
  SaveBookPackageInput,
} from '../library/types';

const DB_NAME = 'personal_digital_library_db';
const DB_VERSION = 1;

const STORE_BOOKS = 'books';
const STORE_CHAPTERS = 'chapters';
const STORE_COVERS = 'covers';
const STORE_FILES = 'files';

let dbPromise: Promise<IDBDatabase> | null = null;

function ensureIndexedDB(): IDBFactory {
  if (typeof indexedDB === 'undefined') {
    throw new Error('当前浏览器不支持 IndexedDB，无法持久化保存本地书籍。');
  }
  return indexedDB;
}

function openLibraryDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const idb = ensureIndexedDB();
    const request = idb.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        const booksStore = db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        booksStore.createIndex('importedAt', 'importedAt', { unique: false });
        booksStore.createIndex('title', 'title', { unique: false });
        booksStore.createIndex('author', 'author', { unique: false });
        booksStore.createIndex('category', 'category', { unique: false });
        booksStore.createIndex('sourceBookId', 'sourceBookId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
        const chaptersStore = db.createObjectStore(STORE_CHAPTERS, {
          keyPath: 'id',
        });
        chaptersStore.createIndex('bookId', 'bookId', { unique: false });
        chaptersStore.createIndex('bookOrder', ['bookId', 'order'], {
          unique: true,
        });
      }

      if (!db.objectStoreNames.contains(STORE_COVERS)) {
        db.createObjectStore(STORE_COVERS, { keyPath: 'bookId' });
      }

      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'bookId' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(
        request.error || new Error('打开本地 IndexedDB 数据库失败。'),
      );
    };
  });

  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error('IndexedDB 请求执行失败。'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error || new Error('IndexedDB 事务提交失败。'));
    tx.onabort = () =>
      reject(tx.error || new Error('IndexedDB 事务已中止。'));
  });
}

/**
 * Request persistent storage permission from the browser so local books
 * are preserved across restarts and low-disk eviction checks.
 */
async function requestPersistentStorage(): Promise<void> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.persist === 'function'
    ) {
      await navigator.storage.persist();
    }
  } catch {
    // Non-fatal if browser denies or ignores persist()
  }
}

export function generateLocalBookId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function makeChapterRecordId(bookId: string, order: number): string {
  return `${bookId}::${String(order).padStart(5, '0')}`;
}

export async function listBooks(): Promise<LocalBookRecord[]> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_BOOKS, 'readonly');
  const store = tx.objectStore(STORE_BOOKS);
  const all = await requestToPromise(store.getAll());
  return all as LocalBookRecord[];
}

export async function getBook(bookId: string): Promise<LocalBookRecord | null> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_BOOKS, 'readonly');
  const result = await requestToPromise(tx.objectStore(STORE_BOOKS).get(bookId));
  return (result as LocalBookRecord | undefined) ?? null;
}

export async function findBookBySourceBookId(
  sourceBookId: string,
): Promise<LocalBookRecord | null> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_BOOKS, 'readonly');
  const idx = tx.objectStore(STORE_BOOKS).index('sourceBookId');
  const result = await requestToPromise(idx.get(sourceBookId));
  return (result as LocalBookRecord | undefined) ?? null;
}

export async function saveBookPackage(
  input: SaveBookPackageInput,
): Promise<LocalBookRecord> {
  await requestPersistentStorage();
  const db = await openLibraryDb();
  const tx = db.transaction(
    [STORE_BOOKS, STORE_CHAPTERS, STORE_COVERS, STORE_FILES],
    'readwrite',
  );

  const booksStore = tx.objectStore(STORE_BOOKS);
  const chaptersStore = tx.objectStore(STORE_CHAPTERS);
  const coversStore = tx.objectStore(STORE_COVERS);
  const filesStore = tx.objectStore(STORE_FILES);

  // Clear existing chapters for this bookId when updating/overwriting
  const existingKeys = await requestToPromise(
    chaptersStore.index('bookId').getAllKeys(IDBKeyRange.only(input.book.id)),
  );
  for (const key of existingKeys) {
    chaptersStore.delete(key);
  }

  let loadedChapterCount = 0;
  let totalChars = 0;
  for (const ch of input.chapters) {
    if (ch.loaded) {
      loadedChapterCount += 1;
      totalChars += ch.charCount;
    }
    chaptersStore.put(ch);
  }

  const now = new Date().toISOString();
  const finalBook: LocalBookRecord = {
    ...input.book,
    chapterCount: input.chapters.length,
    loadedChapterCount,
    totalChars,
    hasCover: Boolean(input.cover) || input.book.hasCover,
    hasOriginalFile: Boolean(input.originalFile) || input.book.hasOriginalFile,
    updatedAt: now,
  };

  booksStore.put(finalBook);

  if (input.cover) {
    const coverRecord: LocalCoverRecord = {
      bookId: finalBook.id,
      mimeType: input.cover.mimeType,
      blob: input.cover.blob,
      updatedAt: now,
    };
    coversStore.put(coverRecord);
  }

  if (input.originalFile) {
    const fileRecord: LocalFileRecord = {
      bookId: finalBook.id,
      fileName: input.originalFile.fileName,
      mimeType: input.originalFile.mimeType,
      size: input.originalFile.blob.size,
      blob: input.originalFile.blob,
      updatedAt: now,
    };
    filesStore.put(fileRecord);
  }

  await transactionDone(tx);
  return finalBook;
}

export async function updateBookMetadata(
  bookId: string,
  patch: Partial<
    Pick<
      LocalBookRecord,
      | 'title'
      | 'author'
      | 'authors'
      | 'category'
      | 'summary'
      | 'license'
      | 'dynasty'
      | 'publisher'
      | 'publicationYear'
      | 'isbn'
      | 'holdings'
      | 'sourceUrl'
      | 'language'
      | 'translators'
    >
  >,
): Promise<LocalBookRecord> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_BOOKS, 'readwrite');
  const store = tx.objectStore(STORE_BOOKS);
  const existing = (await requestToPromise(store.get(bookId))) as
    | LocalBookRecord
    | undefined;

  if (!existing) {
    throw new Error('未找到对应的本地书籍记录。');
  }

  const updated: LocalBookRecord = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  store.put(updated);
  await transactionDone(tx);
  return updated;
}

export async function updateBookCover(
  bookId: string,
  blob: Blob,
  mimeType: string,
): Promise<LocalBookRecord> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_BOOKS, STORE_COVERS], 'readwrite');
  const booksStore = tx.objectStore(STORE_BOOKS);
  const coversStore = tx.objectStore(STORE_COVERS);

  const existing = (await requestToPromise(booksStore.get(bookId))) as
    | LocalBookRecord
    | undefined;
  if (!existing) {
    throw new Error('未找到对应的本地书籍记录。');
  }

  const now = new Date().toISOString();
  coversStore.put({
    bookId,
    mimeType,
    blob,
    updatedAt: now,
  } satisfies LocalCoverRecord);

  const updated: LocalBookRecord = {
    ...existing,
    hasCover: true,
    updatedAt: now,
  };
  booksStore.put(updated);

  await transactionDone(tx);
  return updated;
}

export async function removeBookCover(bookId: string): Promise<LocalBookRecord> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_BOOKS, STORE_COVERS], 'readwrite');
  const booksStore = tx.objectStore(STORE_BOOKS);
  const coversStore = tx.objectStore(STORE_COVERS);

  const existing = (await requestToPromise(booksStore.get(bookId))) as
    | LocalBookRecord
    | undefined;
  if (!existing) {
    throw new Error('未找到对应的本地书籍记录。');
  }

  coversStore.delete(bookId);
  const updated: LocalBookRecord = {
    ...existing,
    hasCover: false,
    updatedAt: new Date().toISOString(),
  };
  booksStore.put(updated);

  await transactionDone(tx);
  return updated;
}

/**
 * Upsert one or more newly fetched chapters for an existing book and
 * atomically recalculate loadedChapterCount and totalChars.
 */
export async function upsertBookChapters(
  bookId: string,
  chaptersToPut: LocalChapterRecord[],
): Promise<LocalBookRecord> {
  const db = await openLibraryDb();
  const tx = db.transaction([STORE_BOOKS, STORE_CHAPTERS], 'readwrite');
  const booksStore = tx.objectStore(STORE_BOOKS);
  const chaptersStore = tx.objectStore(STORE_CHAPTERS);

  const existingBook = (await requestToPromise(booksStore.get(bookId))) as
    | LocalBookRecord
    | undefined;
  if (!existingBook) {
    throw new Error('未找到对应的本地书籍记录。');
  }

  for (const ch of chaptersToPut) {
    chaptersStore.put(ch);
  }

  const allChapters = (await requestToPromise(
    chaptersStore.index('bookId').getAll(IDBKeyRange.only(bookId)),
  )) as LocalChapterRecord[];

  let loadedChapterCount = 0;
  let totalChars = 0;
  for (const ch of allChapters) {
    if (ch.loaded) {
      loadedChapterCount += 1;
      totalChars += ch.charCount;
    }
  }

  const updatedBook: LocalBookRecord = {
    ...existingBook,
    chapterCount: allChapters.length,
    loadedChapterCount,
    totalChars,
    updatedAt: new Date().toISOString(),
  };
  booksStore.put(updatedBook);

  await transactionDone(tx);
  return updatedBook;
}

export async function getBookChaptersMeta(
  bookId: string,
): Promise<LocalChapterMeta[]> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_CHAPTERS, 'readonly');
  const all = (await requestToPromise(
    tx.objectStore(STORE_CHAPTERS).index('bookId').getAll(IDBKeyRange.only(bookId)),
  )) as LocalChapterRecord[];

  return all
    .sort((a, b) => a.order - b.order)
    .map((ch) => ({
      id: ch.id,
      bookId: ch.bookId,
      order: ch.order,
      title: ch.title,
      pageTitle: ch.pageTitle,
      sourceUrl: ch.sourceUrl,
      loaded: ch.loaded,
      charCount: ch.charCount,
      blockCount: ch.blockCount,
    }));
}

export async function getChapterRecord(
  chapterId: string,
): Promise<LocalChapterRecord | null> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_CHAPTERS, 'readonly');
  const result = await requestToPromise(
    tx.objectStore(STORE_CHAPTERS).get(chapterId),
  );
  return (result as LocalChapterRecord | undefined) ?? null;
}

export async function getCoverRecord(
  bookId: string,
): Promise<LocalCoverRecord | null> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_COVERS, 'readonly');
  const result = await requestToPromise(
    tx.objectStore(STORE_COVERS).get(bookId),
  );
  return (result as LocalCoverRecord | undefined) ?? null;
}

export async function getOriginalFileRecord(
  bookId: string,
): Promise<LocalFileRecord | null> {
  const db = await openLibraryDb();
  const tx = db.transaction(STORE_FILES, 'readonly');
  const result = await requestToPromise(
    tx.objectStore(STORE_FILES).get(bookId),
  );
  return (result as LocalFileRecord | undefined) ?? null;
}

export async function deleteBook(bookId: string): Promise<void> {
  const db = await openLibraryDb();
  const tx = db.transaction(
    [STORE_BOOKS, STORE_CHAPTERS, STORE_COVERS, STORE_FILES],
    'readwrite',
  );

  const booksStore = tx.objectStore(STORE_BOOKS);
  const chaptersStore = tx.objectStore(STORE_CHAPTERS);
  const coversStore = tx.objectStore(STORE_COVERS);
  const filesStore = tx.objectStore(STORE_FILES);

  booksStore.delete(bookId);
  coversStore.delete(bookId);
  filesStore.delete(bookId);

  const chapterKeys = await requestToPromise(
    chaptersStore.index('bookId').getAllKeys(IDBKeyRange.only(bookId)),
  );
  for (const key of chapterKeys) {
    chaptersStore.delete(key);
  }

  await transactionDone(tx);
}

export async function getLibraryStorageStats(): Promise<LibraryStorageStats> {
  const books = await listBooks();
  let chapterCount = 0;
  let totalChars = 0;
  for (const b of books) {
    chapterCount += b.loadedChapterCount;
    totalChars += b.totalChars;
  }

  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  let persisted: boolean | null = null;

  try {
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        usageBytes = typeof est.usage === 'number' ? est.usage : null;
        quotaBytes = typeof est.quota === 'number' ? est.quota : null;
      }
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    }
  } catch {
    // Ignore storage estimate permission errors
  }

  return {
    bookCount: books.length,
    chapterCount,
    totalChars,
    usageBytes,
    quotaBytes,
    persisted,
  };
}
