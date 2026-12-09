/**
 * Universal artist / featured-artist parsing.
 *
 * Output order follows first appearance, formatting noise is removed, matching
 * keys are case/diacritic/punctuation insensitive, and duplicates are removed.
 * Track titles are never rewritten here; only artist names are extracted.
 */

/** Markers that may introduce a featured artist inside `(...)` / `[...]`. */
const BRACKET_MARKERS = "(?:feat\\.?|featuring|ft\\.?|with|w/|vs\\.?|versus|prod\\.?|при\\s+уч\\.?|уч\\.?)";
const BRACKETED_FEATURE_RE = new RegExp(`[\\(\\[]\\s*${BRACKET_MARKERS}\\s*([^\\)\\]]+?)\\s*[\\)\\]]`, "gi");

/**
 * Bare trailing features. `with` is intentionally absent for titles: real
 * songs like «Dancing with Myself» / «Stay with Me» must not produce a fake
 * featured artist named «Myself» / «Me».
 */
const TRAILING_FEATURE_RE = /\s+(?:feat\.?|featuring|ft\.?|vs\.?|versus|при\s+уч\.?|уч\.?)\s+(.+)$/i;
/** In the artist field a trailing `with` is a normal duet marker. */
const TRAILING_ARTIST_FEATURE_RE = /\s+(?:feat\.?|featuring|ft\.?|with|vs\.?|versus|при\s+уч\.?|уч\.?)\s+(.+)$/i;
const SUFFIX_DASH_FEATURE_RE = /\s+[-–—]\s+(?:feat\.?|featuring|ft\.?|with|vs\.?|versus)\s+(.+)$/i;

/**
 * Separator between two artist names (captured so commas can be re-joined).
 * `loose` adds `,` and `&`, which are only reliable inside explicit feature
 * lists: they also decorate single band names like «Simon & Garfunkel» or
 * «Tyler, The Creator», so the artist field never splits on them.
 */
const FIELD_SEP_RE = new RegExp(
  "(\\s*(?:;|×|\\|)\\s*|\\s+(?:feat\\.?|featuring|ft\\.?|with|w/|vs\\.?|versus|prod\\.?|при\\s+уч\\.?|уч\\.?)\\s+|\\s+/\\s+)",
  "gi",
);
const LIST_SEP_RE = new RegExp(
  "(\\s*(?:,|&|;|×|\\|)\\s*|\\s+(?:feat\\.?|featuring|ft\\.?|with|w/|vs\\.?|versus|prod\\.?|при\\s+уч\\.?|уч\\.?)\\s+|\\s+[xX+]\\s+|\\s+/\\s+)",
  "gi",
);
/** `Tyler, The Creator` / `Florence + the Machine`: keep comma continuations. */
const COMMA_CONTINUATION_RE = /^(?:the|a|an|of|de|da|di|van|von|y|and)\s+\S/i;
const LOWERCASE_CONTINUATION_RE = /^\p{Ll}/u;

const LEADING_FEATURE_RE = /^(?:feat\.?|featuring|ft\.?|prod\.?|при\s+уч\.?|уч\.?)\s+/i;
const LEADING_GARBAGE_RE = /^(?:official(?:\s+(?:audio|video|music))?|audio|video|lyrics?|music\s+video|prod\.?)\s+/i;
const GARBAGE_NAMES = new Set(
  [
    "feat", "feat.", "ft", "ft.", "featuring", "with", "w/", "vs", "vs.", "versus", "prod", "prod.",
    "при", "при уч", "при уч.", "уч", "уч.", "official", "official video", "official audio", "audio",
    "video", "lyrics", "music video", "unknown", "unknown artist", "artist", "artists", "various",
    "various artists", "va", "v/a", "youtube", "youtube music", "yt music", "ytm", "no artist",
    "none", "null", "undefined", "n/a", "na", "n.a.", "n.a", "nil", "nobody", "?", "??", "-", "—",
  ].map((value) => value.toLowerCase()),
);

function stripNoise(raw: string | null | undefined): string {
  let value = (raw ?? "").trim();
  if (!value) return "";
  value = value.replace(/[\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, "").trim();
  value = value.replace(/\s*[-–—]\s*(topic|vevo|official(?:\s+(?:video|audio|channel))?)\s*$/i, "");
  value = value.replace(/\s+(?:vevo|topic)\s*$/i, "");
  value = value.replace(/\s+official(?:\s+(?:video|audio|channel))?\s*$/i, "");
  value = value.replace(/[\(\[]\s*(?:official|lyrics?|audio|video|hd|hq|remaster(?:ed)?)[^\)\]]*[\)\]]/gi, "");
  value = value.replace(/\s+/g, " ").trim();
  value = value.replace(LEADING_FEATURE_RE, "").trim();
  value = value.replace(LEADING_GARBAGE_RE, "").trim();
  value = value.replace(/^[-–—,;&/+|\s[\](){}•*~:]+|[-–—,;&/+|\s[\](){}•*~:]+$/g, "").trim();
  if (!value) return "";
  if (GARBAGE_NAMES.has(value.toLowerCase())) return "";
  if (!/[\p{L}\p{N}]/u.test(value)) return "";
  return value;
}

/** Stable duplicate key; output preserves the original human-readable name. */
export function artistNameKey(raw: string): string {
  const name = stripNoise(raw);
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pushUnique(out: string[], seen: Set<string>, raw: string) {
  const name = stripNoise(raw);
  if (!name) return;
  const key = artistNameKey(name);
  if (!key || seen.has(key)) return;
  seen.add(key);
  out.push(name);
}

/** Split an artist list, keeping `Tyler, The Creator` style names intact. */
function splitArtistNames(raw: string, loose = false): string[] {
  if (!raw.trim()) return [];
  const tokens = raw.split(loose ? LIST_SEP_RE : FIELD_SEP_RE);
  const out: string[] = [];
  let pendingSep = "";
  for (let i = 0; i < tokens.length; i += 2) {
    const name = (tokens[i] ?? "").trim();
    const sepAfter = tokens[i + 1] ?? "";
    if (name) {
      const previous = out.length > 0 ? out[out.length - 1] : null;
      const isComma = /^\s*,\s*$/.test(pendingSep);
      const continuation =
        isComma &&
        previous !== null &&
        (COMMA_CONTINUATION_RE.test(name) ||
          (name.length > 2 && LOWERCASE_CONTINUATION_RE.test(name)));
      const duplicate = previous !== null && artistNameKey(previous) === artistNameKey(name);
      if (continuation && !duplicate) {
        out[out.length - 1] = `${previous}, ${name}`;
      } else if (!duplicate) {
        out.push(name);
      }
    }
    pendingSep = sepAfter;
  }
  return out;
}

function pushList(out: string[], seen: Set<string>, raw: string | null | undefined, loose = false) {
  for (const part of splitArtistNames(raw ?? "", loose)) pushUnique(out, seen, part);
}

function trimFeatureTail(raw: string): string {
  let value = raw.trim();
  value = value.split(/[\(\[]/)[0]?.trim() ?? value;
  value = value.split(/\s+[-–—]\s+/)[0]?.trim() ?? value;
  value = value.replace(/[\)\]]+\s*$/, "").trim();
  return value;
}

function extractFeatures(raw: string | null | undefined, fromArtistField = false): string[] {
  const value = raw ?? "";
  const out: string[] = [];
  const localSeen = new Set<string>();
  // `BRACKETED_FEATURE_RE` is global; reset scan state per track.
  BRACKETED_FEATURE_RE.lastIndex = 0;
  for (const match of value.matchAll(BRACKETED_FEATURE_RE)) {
    if (match[1]) pushList(out, localSeen, match[1], true);
  }
  BRACKETED_FEATURE_RE.lastIndex = 0;
  const dash = value.match(SUFFIX_DASH_FEATURE_RE);
  if (dash?.[1]) pushList(out, localSeen, trimFeatureTail(dash[1]), true);
  const trailing = value.match(fromArtistField ? TRAILING_ARTIST_FEATURE_RE : TRAILING_FEATURE_RE);
  if (trailing?.[1]) pushList(out, localSeen, trimFeatureTail(trailing[1]), true);
  return out;
}

/** Base (non-featured) artists of the artist field, in original order. */
function baseArtistNames(raw: string | null | undefined): string[] {
  const value = (raw ?? "").trim();
  if (!value) return [];
  const withoutBrackets = value.replace(BRACKETED_FEATURE_RE, " ").trim();
  BRACKETED_FEATURE_RE.lastIndex = 0;
  const source = withoutBrackets || value;
  const names: string[] = [];
  const seen = new Set<string>();
  pushList(names, seen, source);
  return names;
}

/** One primary artist, with feature markers / `- Topic` / `VEVO` noise removed. */
export function primaryArtist(artistRaw: string | null | undefined, titleRaw?: string | null): string {
  const base = baseArtistNames(artistRaw);
  if (base.length > 0) return base[0];
  // No usable artist field: do not promote a title feature to "the artist".
  return stripNoise(artistRaw ?? "") || "Неизвестный исполнитель";
}

/** All artists in first-appearance order: field artists + feats in artist/title. */
export function parseTrackArtists(artistRaw: string | null | undefined, titleRaw?: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const title = (titleRaw ?? "").trim();
  const rawArtist = (artistRaw ?? "").trim();

  // Base names of the artist field first: they are the primary artist(s).
  for (const name of baseArtistNames(rawArtist)) pushUnique(out, seen, name);

  // Features from the artist field are first-class artists, features from the
  // title are extracted only — the title itself is never rewritten.
  for (const name of extractFeatures(rawArtist, true)) pushUnique(out, seen, name);
  for (const name of extractFeatures(title, false)) pushUnique(out, seen, name);

  if (out.length === 0) {
    const fallback = stripNoise(rawArtist);
    if (fallback) out.push(fallback);
  }
  return out;
}

/** Merge authoritative metadata + locally parsed artists without duplicates. */
export function mergeArtistNames(primary: string[] | null | undefined, parsed: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(Array.isArray(primary) ? primary : []), ...parsed]) {
    pushUnique(out, seen, raw);
  }
  return out;
}
