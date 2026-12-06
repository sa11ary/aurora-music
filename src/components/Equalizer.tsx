import clsx from "clsx";

interface EqualizerProps {
  playing?: boolean;
  className?: string;
  bars?: number;
}

const HEIGHTS = ["55%", "100%", "70%", "90%", "45%"];

export function Equalizer({ playing = true, className, bars = 4 }: EqualizerProps) {
  return (
    <div
      className={clsx("flex h-3.5 items-end gap-[2.5px]", className)}
      aria-hidden="true"
    >
      {Array.from({ length: bars }).map((_, index) => (
        <span
          key={index}
          className="eq-bar w-[2.5px] rounded-full bg-current"
          style={{
            height: HEIGHTS[index % HEIGHTS.length],
            animationDelay: `${index * 0.16}s`,
            animationDuration: `${0.85 + (index % 3) * 0.14}s`,
            animationPlayState: playing ? "running" : "paused",
          }}
        />
      ))}
    </div>
  );
}
