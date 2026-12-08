/**
 * Универсальный разбор исполнителей трека.
 *
 * Возвращает ВСЕХ артистов — и из поля `artist` (`A, B & C feat. D`),
 * и приглашённых из названия (`Song (feat. X)`, `Song [ft. Y]`, `Song feat. Z`).
 * Убирает служебный мусор (`- Topic`, `VEVO`, `Official`) и дубликаты.
 */

const FEATURE_RE = /[\(\[]\s*(?:feat\.?|ft\.?|with|prod\.?|при\s+уч\.?)\s*([^)\]]+?)\s*[\)\]]/gi;
const TRAILING_FEATURE_RE = /\s+(?:feat\.?|ft\.?|with)\s+(.+)$/i;
const SPLIT_RE = /\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\s[x×]\s)\s*/i;

function stripNoise(raw: string | null | undefined): string {
  let s = (raw ?? "").trim();
  // "Artist - Topic", "Artist - VEVO", "Artist Official"
  s = s.replace(/\s*[-–—]\s*(topic|vevo|official(?:\s+(?:video|audio|channel))?)\s*$/i, "");
  s = s.replace(/\s+(?:vevo|topic)\s*$/i, "");
  s = s.replace(/\s+official(?:\s+(?:video|audio|channel))?\s*$/i, "");
  // remove bracketed junk left inside a name
  s = s.replace(/[\(\[]\s*(?:official|lyrics?|audio|video|hd|hq|remaster(?:ed)?)[^)\]]*[\)\]]/gi, "");
  s = s.replace(/\s+/g, " ").trim();
  return s.replace(/^[-–—,;&\/\s]+|[-–—,;&\/\s]+$/g, "").trim();
}

function pushUnique(out: string[], seen: Set<string>, raw: string) {
  const name = stripNoise(raw);
  if (!name) return;
  const key = name.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  out.push(name);
}

/** Один «главный» исполнитель — для карточки артиста и запросов к API. */
export function primaryArtist(artistRaw: string | null | undefined, titleRaw?: string | null): string {
  const names = parseTrackArtists(artistRaw ?? "", titleRaw ?? "");
  return names[0] || stripNoise(artistRaw ?? "") || "Неизвестный исполнитель";
}

/** Все исполнители трека в порядке появления, без дублей. */
export function parseTrackArtists(artistRaw: string | null | undefined, titleRaw?: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const title = (titleRaw ?? "").trim();
  const featuredFromTitle: string[] = [];
  if (title) {
    for (const m of title.matchAll(FEATURE_RE)) {
      if (m[1]) featuredFromTitle.push(m[1]);
    }
    const trailing = title.match(TRAILING_FEATURE_RE);
    if (trailing?.[1]) featuredFromTitle.push(trailing[1]);
  }

  const rawArtist = (artistRaw ?? "").trim();
  if (rawArtist) {
    for (const part of rawArtist.split(SPLIT_RE)) {
      pushUnique(out, seen, part);
    }
  }

  for (const part of featuredFromTitle) {
    // внутри одной скобки может быть "X & Y"
    for (const sub of part.split(SPLIT_RE)) pushUnique(out, seen, sub);
  }

  if (out.length === 0) {
    const fallback = stripNoise(rawArtist);
    if (fallback) out.push(fallback);
  }
  return out;
}

/**
 * Объединяет уже известных артистов (метаданные Deezer/iTunes) с локально
 * разобранными: порядок — сначала метаданные, затем фиты из названия,
 * дубликаты (без учёта регистра) выкидываются.
 */
export function mergeArtistNames(primary: string[] | null | undefined, parsed: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(Array.isArray(primary) ? primary : []), ...parsed]) {
    const name = stripNoise(raw);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}
