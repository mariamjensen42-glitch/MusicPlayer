import { useMemo } from "react";
import type { ArtistGroup, Track } from "./types";
import { IconNote, IconPlaySm } from "./icons";
import { hashHue } from "./utils";

interface Props {
  view: "artists" | "albums" | "folders";
  tracks: Track[];
  onSelect: (v: "artists" | "albums", key: string) => void;
}

export function ArtistsAlbumsView({ view, tracks, onSelect }: Props) {
  const groups: ArtistGroup[] = useMemo(() => {
    if (view === "artists" || view === "albums") {
      const map = new Map<string, { cover?: string; count: number }>();
      tracks.forEach((t) => {
        const key = view === "artists" ? t.artist || "未知艺术家" : t.album || "未知专辑";
        const entry = map.get(key);
        if (entry) entry.count++;
        else map.set(key, { cover: t.cover, count: 1 });
      });
      return [...map.entries()]
        .sort((a, b) => a[0].localeCompare(b[0], "zh"))
        .map(([name, info]) => ({ name, ...info }));
    }
    const map = new Map<string, number>();
    tracks.forEach((t) => {
      const dir = t.relPath ? t.relPath.split(/[/\\]/).slice(0, -1).join("/") || "/" : "/";
      map.set(dir, (map.get(dir) || 0) + 1);
    });
    return [...map.entries()].map(([name, count]) => ({ name, cover: undefined, count }));
  }, [view, tracks]);

  return (
    <div className="sp-grid">
      {groups.map((g) => (
        <div
          key={g.name}
          className="sp-card"
          onClick={() => onSelect(view as "artists" | "albums", g.name)}
        >
          <div
            className="sp-card-cover"
            style={{
              background: g.cover
                ? "#1f1f1f"
                : `linear-gradient(135deg, hsl(${hashHue(g.name)} 70% 50%), hsl(${hashHue(g.name) + 45} 70% 36%))`,
            }}
          >
            {g.cover ? <img className="sp-cover-img" src={g.cover} alt="" /> : IconNote}
            <span className="sp-card-play">{IconPlaySm}</span>
          </div>
          <div className="sp-card-name">{g.name}</div>
          <div className="sp-card-meta">{g.count} 首</div>
        </div>
      ))}
    </div>
  );
}
