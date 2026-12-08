import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ArrowLeft, Disc3, Play, Radio, UserRound, Waves } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { useWave } from "../state/WaveContext";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { primaryArtist } from "../lib/artists";
import type { Track } from "../types";

interface DeezerArtistFull { id:number; name:string; picture_big?:string; picture_medium?:string; nb_fan?:number; nb_album?:number }
interface DeezerTrack { id:number; title:string; duration?:number; album?:{ title?:string; cover_medium?:string; cover_big?:string }; artist?:{ name?:string } }
interface DeezerAlbum { id:number; title:string; cover_medium?:string; record_type?:string; release_date?:string; artist?:{ name?:string }; nb_tracks?:number }
interface AlbumTracks { data?: Array<{ id:number; title:string; duration?:number; artist?:{name?:string} }>; tracks?: { data?: Array<{id:number;title:string;duration?:number;artist?:{name?:string}}> } }

interface ItunesTrack {
  wrapperType?: string; kind?: string;
  trackId?: number; trackName?: string; artistName?: string; collectionName?: string;
  artworkUrl100?: string; trackTimeMillis?: number; primaryGenreName?: string; releaseDate?: string;
}

interface Card {
  name: string;
  picture: string;
  fans?: number;
  albumsCount?: number;
  source: "deezer" | "itunes";
}

interface TopItem { key: string; title: string; artist: string; album: string; cover: string; duration: number }
interface AlbumItem { key: string; title: string; cover: string; meta: string }

function trackOf(t: DeezerTrack | null | undefined, artistName: string | null | undefined): Track {
  const safeT = t ?? ({ title: "", } as DeezerTrack);
  const artist = safeT.artist?.name ?? artistName ?? "Неизвестный исполнитель";
  const title = typeof safeT.title === "string" && safeT.title.trim() ? safeT.title : "Без названия";
  return {
    id: `spotify::${artist}::${title}`,
    title,
    artist,
    album: safeT.album?.title ?? "",
    cover: safeT.album?.cover_medium ?? safeT.album?.cover_big ?? "",
    duration: typeof safeT.duration === "number" && Number.isFinite(safeT.duration) ? safeT.duration : 0,
  };
}

function artOf(url?: string): string {
  if (typeof url !== "string" || !url) return "";
  return url.replace(/\/\d+x\d+bb\./, "/600x600bb.").replace("100x100bb", "600x600bb");
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T | null> {
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Шаг 1+2: точный поиск артиста в Deezer, иначе — по трекам. Возвращает id. */
async function resolveDeezerArtistId(name: string, signal: AbortSignal): Promise<number | null> {
  const target = (name ?? "").trim().toLowerCase(); if (!target) return null;
  const search = await fetchJson<{ data?: DeezerArtistFull[] }>(
    `https://api.deezer.com/search/artist?q=${encodeURIComponent(name ?? "")}&limit=5`,
    signal,
  );
  const searchData = Array.isArray(search?.data) ? search.data : [];
  const exact = searchData.find((a) => typeof a?.name === "string" && a.name.trim().toLowerCase() === target);
  if (exact?.id) return exact.id;

  // Шаг 2: артист может не находиться напрямую — вытаскиваем из результатов треков.
  const tracks = await fetchJson<{ data?: DeezerTrack[] }>(
    `https://api.deezer.com/search?q=${encodeURIComponent(`artist:"${name ?? ""}"`)}&limit=5`,
    signal,
  );
  const trackData = Array.isArray(tracks?.data) ? tracks.data : [];
  const fromTrack = trackData[0]?.artist as (DeezerArtistFull | undefined);
  if (fromTrack && (fromTrack as { id?: number }).id) return (fromTrack as { id: number }).id;
  // Мягкий фолбэк на первое совпадение поиска артиста.
  return searchData[0]?.id ?? null;
}

/** Шаг 3: Apple iTunes — карточка всегда собирается, даже без Deezer. */
async function resolveItunes(name: string, signal: AbortSignal): Promise<{ card: Card; top: TopItem[]; albums: AlbumItem[] } | null> {
  const target = (name ?? "").trim().toLowerCase();
  let results: ItunesTrack[] = [];
  for (const country of ["ru", "us"]) {
    const json = await fetchJson<{ results?: ItunesTrack[] }>(
      `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&country=${country}&media=music&entity=song&limit=25`,
      signal,
    );
    const all = (Array.isArray(json?.results) ? json.results : []).filter((t): t is ItunesTrack => Boolean(t?.trackName && t?.artistName));
    const own = all.filter((t) => {
      const a = (t.artistName ?? "").toLowerCase();
      return a.includes(target) || target.includes(a);
    });
    results = own.length > 0 ? own : all;
    if (results.length > 0) break;
  }
  if (results.length === 0) return null;

  const firstResult = Array.isArray(results) && results.length > 0 ? results[0] : null; if (!firstResult) return null;
  const artistName = firstResult.artistName ?? name ?? "Неизвестный исполнитель";
  const seen = new Set<string>();
  const top: TopItem[] = [];
  for (const t of results) {
    const title = (t.trackName ?? "").trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    top.push({
      key: `it-${t.trackId ?? key}`,
      title,
      artist: t.artistName ?? artistName,
      album: t.collectionName ?? "",
      cover: artOf(t.artworkUrl100),
      duration: Math.round((t.trackTimeMillis ?? 0) / 1000),
    });
  }

  const albumMap = new Map<string, AlbumItem>();
  for (const t of results) {
    const title = t.collectionName?.trim();
    if (!title || albumMap.has(title)) continue;
    albumMap.set(title, {
      key: `it-album-${title}`,
      title,
      cover: artOf(t.artworkUrl100),
      meta: [t.primaryGenreName, (t.releaseDate ?? "").slice(0, 4)].filter(Boolean).join(" · ") || "альбом",
    });
  }

  return {
    card: {
      name: artistName,
      picture: artOf(firstResult.artworkUrl100),
      albumsCount: albumMap.size,
      source: "itunes",
    },
    top,
    albums: [...albumMap.values()],
  };
}

export function ArtistView({ name }: { name: string }) {
  const player = usePlayer();
  const wave = useWave();
  const cleanName = primaryArtist(name, "");
  const [card, setCard] = useState<Card | null>(null);
  const [top, setTop] = useState<TopItem[]>([]);
  const [albums, setAlbums] = useState<AlbumItem[]>([]);
  const [related, setRelated] = useState<DeezerArtistFull[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedAlbum, setSelectedAlbum] = useState<(AlbumItem & { tracks?: Track[] }) | null>(null);
  const [albumLoading, setAlbumLoading] = useState(false);
  const albumControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setSelectedAlbum(null);
    setCard(null);
    setTop([]);
    setAlbums([]);
    setRelated([]);

    void (async () => {
      try {
        const id = await resolveDeezerArtistId(cleanName, controller.signal);
        if (id) {
          const [a, t, al, rel] = await Promise.all([
            fetchJson<DeezerArtistFull>(`https://api.deezer.com/artist/${id}`, controller.signal),
            fetchJson<{ data?: DeezerTrack[] }>(`https://api.deezer.com/artist/${id}/top?limit=15`, controller.signal),
            fetchJson<{ data?: DeezerAlbum[] }>(`https://api.deezer.com/artist/${id}/albums?limit=12`, controller.signal),
            fetchJson<{ data?: DeezerArtistFull[] }>(`https://api.deezer.com/artist/${id}/related?limit=8`, controller.signal),
          ]);
          if (!active) return;
          if (a) {
            setCard({
              name: a.name,
              picture: a.picture_big ?? a.picture_medium ?? "",
              fans: a.nb_fan,
              albumsCount: a.nb_album ?? (al?.data?.length ?? 0),
              source: "deezer",
            });
            setTop((t?.data ?? []).map((x) => ({
              key: `dz-${x.id}`,
              title: x.title,
              artist: x.artist?.name ?? a.name,
              album: x.album?.title ?? "",
              cover: x.album?.cover_medium ?? x.album?.cover_big ?? "",
              duration: x.duration ?? 0,
            })));
            setAlbums((al?.data ?? []).map((x) => ({
              key: `dz-album-${x.id}`,
              title: x.title,
              cover: x.cover_medium ?? "",
              meta: [x.record_type ?? "album", (x.release_date ?? "").slice(0, 4)].filter(Boolean).join(" · "),
            })));
            setRelated(rel?.data ?? []);
            return; // Deezer успешно — дальше не идём
          }
        }

        // Шаг 3: iTunes — гарантированная карточка без «Артист не найден».
        const it = await resolveItunes(cleanName, controller.signal);
        if (!active) return;
        if (it) {
          setCard(it.card);
          setTop(it.top);
          setAlbums(it.albums);
        } else {
          // Совсем ничего не нашлось: показываем минимальную карточку + волну.
          setCard({ name: cleanName, picture: "", source: "itunes" });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => { active = false; controller.abort(); };
  }, [cleanName]);

  useEffect(() => () => { albumControllerRef.current?.abort(); }, []);

  const topTracks = top.map((t) => ({
    id: `spotify::${t.artist}::${t.title}`,
    title: t.title,
    artist: t.artist,
    album: t.album,
    cover: t.cover,
    duration: t.duration,
  })) as Track[];

  const start = () => { if (topTracks.length) player.playFrom(topTracks, 0); };
  const startWave = () => {
    void wave.startWave({ kind: "artist", artist: card?.name ?? cleanName, title: "", trackId: "" });
    window.dispatchEvent(new CustomEvent("aurora:navigate", { detail: { type: "wave" } }));
  };

  const openAlbum = async (a: AlbumItem) => {
    albumControllerRef.current?.abort(); // cancel stale album request
    const controller = new AbortController();
    albumControllerRef.current = controller;
    setSelectedAlbum({ ...a });
    setAlbumLoading(true);
    try {
      if (a.key.startsWith("dz-album-")) {
        const id = a.key.replace("dz-album-", "");
        const j = await fetchJson<AlbumTracks>(`https://api.deezer.com/album/${id}`, controller.signal);
        if (controller.signal.aborted) return;
        const tracks = j?.data ?? j?.tracks?.data ?? [];
        const mapped = tracks.map((x): Track => ({
          id: `spotify::${x.artist?.name ?? cleanName}::${x.title}`,
          title: x.title,
          artist: x.artist?.name ?? cleanName,
          album: a.title,
          cover: a.cover,
          duration: x.duration ?? 0,
        }));
        setSelectedAlbum({ ...a, tracks: mapped });
      } else {
        // iTunes-альбом: берём треки из уже загруженного топа этой коллекции.
        if (controller.signal.aborted) return;
        const tracks: Track[] = top
          .filter((t) => t.album === a.title)
          .map((t): Track => ({ id: `spotify::${t.artist}::${t.title}`, title: t.title, artist: t.artist, album: t.album, cover: t.cover, duration: t.duration }));
        setSelectedAlbum({ ...a, tracks });
      }
    } catch {
      if (!controller.signal.aborted) setSelectedAlbum({ ...a, tracks: [] });
    } finally {
      if (albumControllerRef.current === controller) {
        albumControllerRef.current = null;
        setAlbumLoading(false);
      }
    }
  };

  const playAlbum = () => { if (selectedAlbum?.tracks?.length) player.playFrom(selectedAlbum.tracks, 0); };

  return (
    <div className="scroll-area h-full overflow-y-auto px-8 pb-10 pt-4">
      <div className="mx-auto max-w-[1100px]">
        <motion.button type="button" onClick={() => window.dispatchEvent(new Event("aurora:back"))} className="mb-4 flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[12px] text-white/70 hover:text-white"><ArrowLeft className="h-3.5 w-3.5" />Назад</motion.button>
        {loading && <div className="text-[12px] text-white/45">Загрузка артиста…</div>}

        {card && (
          <>
            <div className="liquid-glass flex items-center gap-5 rounded-[24px] p-5">
              {card.picture ? <img src={card.picture} alt={card.name} className="h-32 w-32 rounded-2xl object-cover" /> : <div className="flex h-32 w-32 items-center justify-center rounded-2xl bg-white/[0.06]"><UserRound className="h-10 w-10 text-white/30" /></div>}
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-[26px] font-bold text-white">{card.name}</h1>
                <div className="mt-1 text-[12px] text-white/45">
                  {card.fans ? `${card.fans.toLocaleString("ru-RU")} фанатов · ` : ""}
                  {card.albumsCount ?? albums.length} альбомов
                  {card.source === "itunes" ? " · Apple Music" : ""}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <motion.button type="button" onClick={start} disabled={topTracks.length === 0} whileTap={{ scale: 0.95 }} className="flex items-center gap-1.5 rounded-full bg-[#ff5c7a] px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-50"><Play className="h-4 w-4 fill-current" />Слушать топ</motion.button>
                  <motion.button type="button" onClick={startWave} whileTap={{ scale: 0.95 }} className="liquid-glass-inner flex items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-semibold text-white"><Waves className="h-4 w-4" />Моя волна по артисту</motion.button>
                </div>
              </div>
            </div>

            {top.length > 0 && (
              <>
                <h2 className="mt-6 text-[15px] font-semibold text-white">Популярные треки</h2>
                <div className="mt-2 flex flex-col gap-1">{top.map((t, i) => {
                  const track = topTracks[i];
                  return (
                    <div key={t.key} className="group flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-white/[0.05]">
                      <span className="w-6 text-right text-[11px] text-white/35">{i + 1}</span>
                      <button type="button" onClick={() => player.playFrom(topTracks, i)} className="min-w-0 flex-1 text-left">
                        <div className="truncate text-[13px] font-medium text-white">{t.title}</div>
                        <div className="truncate text-[11px] text-white/45">{t.album || <ArtistLinks artist={t.artist} title={t.title} />}</div>
                      </button>
                      <AddToPlaylist track={track} />
                    </div>
                  );
                })}</div>
              </>
            )}

            {albums.length > 0 && (
              <>
                <h2 className="mt-6 text-[15px] font-semibold text-white">Дискография</h2>
                <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{albums.map((a) => (
                  <motion.button key={a.key} type="button" onClick={() => void openAlbum(a)} whileTap={{ scale: 0.97 }} className="liquid-glass-inner rounded-2xl p-3 text-left">
                    <div className="mb-2 flex h-28 w-full items-center justify-center overflow-hidden rounded-xl bg-white/[0.05]">{a.cover ? <img src={a.cover} alt="" className="h-full w-full object-cover" /> : <Disc3 className="h-6 w-6 text-white/30" />}</div>
                    <div className="truncate text-[12.5px] font-semibold text-white">{a.title}</div>
                    <div className="truncate text-[10.5px] text-white/45">{a.meta}</div>
                  </motion.button>
                ))}</div>
              </>
            )}

            {selectedAlbum && (
              <div className="liquid-glass mt-5 rounded-[22px] p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold text-white">{selectedAlbum.title}</h3>
                  <motion.button type="button" onClick={playAlbum} disabled={!selectedAlbum.tracks?.length} className="rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-white/80 disabled:opacity-40"><Play className="mr-1 inline h-3.5 w-3.5" />Слушать альбом</motion.button>
                </div>
                {albumLoading && <div className="mt-3 text-[12px] text-white/45">Загрузка треклиста…</div>}
                {!albumLoading && selectedAlbum.tracks && (selectedAlbum.tracks.length === 0
                  ? <div className="mt-3 text-[12px] text-white/45">Треклист недоступен.</div>
                  : <div className="mt-2">{selectedAlbum.tracks.map((t, i) => (
                      <div key={t.id} className="group flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-white/[0.05]">
                        <span className="w-6 text-right text-[11px] text-white/35">{i + 1}</span>
                        <button type="button" onClick={() => player.playFrom(selectedAlbum.tracks ?? [], i)} className="min-w-0 flex-1 truncate text-left text-[12.5px] text-white">{t.title}</button>
                        <AddToPlaylist track={t} />
                      </div>
                    ))}</div>)}
              </div>
            )}

            {related.length > 0 && (
              <>
                <h2 className="mt-6 text-[15px] font-semibold text-white">Похожие исполнители</h2>
                <div className="mt-2 flex flex-wrap gap-3">{related.map((r) => (
                  <motion.button key={r.id} type="button" onClick={() => window.dispatchEvent(new CustomEvent("aurora:navigate", { detail: { type: "artist", name: r.name } }))} className="liquid-glass-inner flex items-center gap-2 rounded-full px-3 py-1.5 text-[11px] text-white/75"><Radio className="h-3 w-3 text-white/35" />{r.name}</motion.button>
                ))}</div>
              </>
            )}

            {top.length === 0 && albums.length === 0 && (
              <div className="mt-6 text-[12px] text-white/45">Треки не найдены, но вы можете запустить «Мою волну» по этому артисту.</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
