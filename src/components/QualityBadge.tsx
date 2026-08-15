/** 在线音质档位 → 展示标签（lx-music 标准档位 + 常见扩展档位） */
export function qualityLabel(q: string): string {
  const map: Record<string, string> = {
    "128k": "128K",
    "192k": "192K",
    "320k": "320K",
    flac: "FLAC",
    flac24bit: "FLAC 24bit",
    master: "Master",
    atmos: "Atmos",
  };
  return map[q] ?? q.toUpperCase();
}

/** 在线音质小徽标（FLAC / 320K / 128K …）；未知档位原样大写展示 */
export function QualityBadge({ quality }: { quality: string }) {
  const label = qualityLabel(quality);
  return <span className="sp-quality-badge" title={`音质 ${label}`}>{label}</span>;
}
