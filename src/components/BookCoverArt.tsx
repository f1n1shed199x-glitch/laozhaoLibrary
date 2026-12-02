import { useEffect, useState } from 'react';
import type { BookFormat } from '../library/types';
import { getCoverRecord } from '../storage/libraryDb';

interface BookCoverArtProps {
  bookId: string;
  title: string;
  author: string;
  format: BookFormat;
  category: string;
  hasCover: boolean;
  coverRevision?: string;
  previewBlob?: Blob | null;
  className?: string;
}

const ARCHIVAL_PALETTES = [
  { bg: '#EFEAE0', border: '#D7CEC0', title: '#1C1917', meta: '#57534E', spine: '#DDD4C5' },
  { bg: '#E6ECEF', border: '#C7D3DB', title: '#16283B', meta: '#4A5D6E', spine: '#D2DCE3' },
  { bg: '#EAECE6', border: '#CCD3C3', title: '#1E2C22', meta: '#4E5D52', spine: '#D7DDD0' },
  { bg: '#F0EAE4', border: '#DBCFC4', title: '#2C1F18', meta: '#665347', spine: '#E1D5C9' },
];

const FORMAT_LABELS: Record<BookFormat, string> = {
  wikisource: '维基文库',
  epub: 'EPUB',
  txt: 'TXT',
  catalog: '国图书目',
};

function pickPalette(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return ARCHIVAL_PALETTES[Math.abs(hash) % ARCHIVAL_PALETTES.length];
}

export function BookCoverArt({
  bookId,
  title,
  author,
  format,
  category,
  hasCover,
  coverRevision,
  previewBlob,
  className = '',
}: BookCoverArtProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setImgFailed(false);

    if (previewBlob) {
      createdUrl = URL.createObjectURL(previewBlob);
      setObjectUrl(createdUrl);
      return () => {
        if (createdUrl) URL.revokeObjectURL(createdUrl);
      };
    }

    if (!hasCover) {
      setObjectUrl(null);
      return;
    }

    void getCoverRecord(bookId)
      .then((rec) => {
        if (!active) return;
        if (rec?.blob) {
          createdUrl = URL.createObjectURL(rec.blob);
          setObjectUrl(createdUrl);
        } else {
          setObjectUrl(null);
        }
      })
      .catch(() => {
        if (active) setObjectUrl(null);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [bookId, hasCover, coverRevision, previewBlob]);

  const palette = pickPalette(`${category}-${title}`);

  if (objectUrl && !imgFailed) {
    return (
      <div
        className={`relative aspect-[3/4] w-full overflow-hidden rounded-md border border-[#E2DCD2] bg-[#EFECE6] ${className}`}
      >
        <img
          src={objectUrl}
          alt={`《${title}》封面`}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      style={{
        backgroundColor: palette.bg,
        borderColor: palette.border,
      }}
      className={`relative aspect-[3/4] w-full overflow-hidden rounded-md border flex flex-col justify-between p-4 select-none ${className}`}
    >
      {/* Subtle book spine crease */}
      <div
        style={{ backgroundColor: palette.spine }}
        className="absolute inset-y-0 left-0 w-2.5 opacity-80"
        aria-hidden="true"
      />

      <div className="pl-2.5 flex items-center justify-between gap-1 text-[11px] font-medium" style={{ color: palette.meta }}>
        <span className="truncate">{category}</span>
        <span className="font-mono shrink-0">{FORMAT_LABELS[format]}</span>
      </div>

      <div className="pl-2.5 my-auto py-2">
        <p
          style={{ color: palette.title }}
          className="font-serif text-base sm:text-lg font-semibold leading-snug line-clamp-4 break-words"
        >
          {title}
        </p>
      </div>

      <div
        style={{ color: palette.meta, borderColor: palette.border }}
        className="pl-2.5 pt-2 border-t text-xs truncate"
      >
        {author}
      </div>
    </div>
  );
}
