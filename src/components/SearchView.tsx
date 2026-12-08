import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Search, X } from "lucide-react";
import { api, errorMessage, humanizeError } from "../lib/api";
import { usePlayer } from "../state/PlayerContext";
import { useToast } from "../state/ToastContext";
import { TrackRow } from "./TrackRow";
import type { Track } from "../types";

const SUGGESTIONS = ["The Weeknd", "Daft Punk", "Tame Impala", "M83", "Arctic Monkeys"];

export function SearchView({ initialQuery = "" }: { initialQuery?: string }) {
  const player = usePlayer();
  const toast = useToast();
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const tokenRef = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      tokenRef.current += 1; // invalidate any in-flight result from an older query
      setResults([]);
      setSearched(false);
      setSearching(false);
      return;
    }

    const token = ++tokenRef.current;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const tracks = await api.search(trimmed);
        if (token !== tokenRef.current) return;
        setResults(tracks);
        setSearched(true);
      } catch (error) {
        if (token !== tokenRef.current) return;
        toast.push(humanizeError(errorMessage(error)), "error");
        setResults([]);
        setSearched(true);
      } finally {
        if (token === tokenRef.current) setSearching(false);
      }
    }, 340);

    return () => window.clearTimeout(timer);
  }, [query]);

  const play = (track: Track, index: number) => {
    if (player.track?.id === track.id) player.toggle();
    else player.playFrom(results, index);
  };

  return (
    <div className="scroll-area flex h-full flex-col overflow-y-auto px-8 pb-10 pt-4">
      <div className="mx-auto w-full max-w-[980px]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-white/35" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                inputRef.current?.blur();
              }
            }}
            placeholder="Треки, исполнители, альбомы..."
            spellCheck={false}
            className="h-12 w-full rounded-2xl border border-white/[0.08] bg-white/[0.05] pl-11 pr-11 text-[14px] text-white/90 placeholder:text-white/30 outline-none transition-colors focus:border-white/15 focus:bg-white/[0.07]"
          />
          <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1">
            {searching && <Loader2 className="h-4 w-4 animate-spin text-white/40" />}
            {query && !searching && (
              <button
                type="button"
                aria-label="Очистить"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 text-white/55 transition-colors hover:bg-white/15 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {!query.trim() && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            className="mt-8"
          >
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/30">
              Попробуйте
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {SUGGESTIONS.map((suggestion) => (
                <motion.button
                  key={suggestion}
                  type="button"
                  whileHover={{ scale: 1.04, backgroundColor: "rgba(255,255,255,0.09)" }}
                  whileTap={{ scale: 0.96 }}
                  onClick={() => setQuery(suggestion)}
                  className="rounded-full border border-white/[0.09] bg-white/[0.04] px-4 py-2 text-[12.5px] text-white/65"
                >
                  {suggestion}
                </motion.button>
              ))}
            </div>
            <div className="mt-10 rounded-3xl border border-white/[0.06] bg-white/[0.025] px-8 py-10 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white/[0.05] text-white/35">
                <Search className="h-5 w-5" />
              </div>
              <div className="mt-4 text-[14px] font-semibold text-white/70">
                Найдите свой следующий трек
              </div>
              <p className="mx-auto mt-1 max-w-sm text-[12.5px] leading-relaxed text-white/35">
                Поиск работает по всей библиотеке YouTube Music и мгновенно добавляет результат в очередь.
              </p>
            </div>
          </motion.div>
        )}

        <AnimatePresence mode="wait">
          {query.trim() && (
            <motion.div
              key="results"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
              className="mt-6"
            >
              <div className="flex items-center justify-between px-1">
                <div className="text-[12px] text-white/40">
                  {searching
                    ? "Ищем..."
                    : searched
                      ? results.length > 0
                        ? `Найдено: ${results.length}`
                        : "Ничего не найдено"
                      : ""}
                </div>
              </div>

              {results.length > 0 && (
                <div className="mt-2 space-y-0.5">
                  {results.map((track, index) => (
                    <motion.div
                      key={track.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(index * 0.018, 0.3) }}
                    >
                      <TrackRow
                        track={track}
                        index={index}
                        active={player.track?.id === track.id}
                        playing={player.isPlaying}
                        onPlay={() => play(track, index)}
                      />
                    </motion.div>
                  ))}
                </div>
              )}

              {!searching && searched && results.length === 0 && (
                <div className="mt-6 rounded-2xl border border-white/[0.06] bg-white/[0.025] px-6 py-12 text-center">
                  <div className="text-[14px] font-semibold text-white/70">Пусто</div>
                  <p className="mt-1 text-[12.5px] text-white/35">
                    Попробуйте другой запрос — название, исполнитель или альбом.
                  </p>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
