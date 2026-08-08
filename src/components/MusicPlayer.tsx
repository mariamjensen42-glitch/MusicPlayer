import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Track, Playlist, RustAudioTrack, PlayMode, WatchFolder, WatchIngestEvent } from "./types";
import { formatTime, hashHue, isTauri, isAudioFile, fileToTrack, loadPlaylists, savePlaylists, loadStats, saveStats, loadQueueKeys, saveQueueKeys } from "./utils";
import { LyricsView } from "./LyricsView";
import { ArtistsAlbumsView } from "./ArtistsAlbumsView";
import { ArtistDetail } from "./ArtistDetail";
import { AlbumDetail } from "./AlbumDetail";
import { TitleBar } from "./TitleBar";
import { Settings } from "./Settings";
import {
  IconLogo, IconHome, IconSearch, IconLibrary, IconFolder, IconNote,
  IconPlus, IconPlay, IconPause, IconPlaySm, IconPauseSm,
  IconPrev, IconNext, IconShuffle, IconRepeat, IconRepeatOne,
  IconVolume, IconTrash, IconBars,
} from "./icons";
import "./MusicPlayer.css";

/** 将 Rust 后端返回的 AudioTrack 转为前端 Track */
function rustToTrack(t: RustAudioTrack): Track {
  return {
    id: crypto.randomUUID(),
    name: t.artist ? `${t.artist} - ${t.name}` : t.name,
    url: convertFileSrc(t.path),
    duration: t.duration,
    size: 0,
    relPath: t.path,
    key: t.path,
    cover: t.cover ?? undefined,
    artist: t.artist ?? undefined,
    album: t.album ?? undefined,
    lyrics: t.lyrics ?? undefined,
  };
}

/** 从完整路径中提取最后一级目录名，用于通知中显示 */
function shortName(path: string | null): string {
  if (!path) return "文件夹";
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function MusicPlayer() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [mode, setMode] = useState<PlayMode>("order");
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<"home" | "search" | "library" | "player" | "settings">("home");
  const [historyFolders, setHistoryFolders] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>(loadPlaylists);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [lyricSize, setLyricSize] = useState(20);
  const [libraryView, setLibraryView] = useState<"all" | "artists" | "albums" | "folders">("all");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [queueKeys, setQueueKeys] = useState<string[]>(loadQueueKeys);
  const [stats, setStats] = useState<Record<string, { count: number; lastPlayed: number }>>(loadStats);
  const [watchFolders, setWatchFolders] = useState<WatchFolder[]>([]);

  // 库页面状态
  const [libQuery, setLibQuery] = useState("");
  const [libSort, setLibSort] = useState<{ key: "name" | "artist" | "album" | "duration"; asc: boolean }>({ key: "name", asc: true });
  const [queueExpanded, setQueueExpanded] = useState(true);

  const audioRef = useRef<HTMLAudioElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  // 始终持有最新 tracks，供 watch-ingest 事件回调做去重判断（避免闭包陈旧值）
  const tracksRef = useRef<Track[]>([]);

  const current = tracks.find((t) => t.id === currentId) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter((t) => t.name.toLowerCase().includes(q));
  }, [tracks, query]);

  useEffect(() => {
    if (!currentId && tracks.length > 0) playTrack(tracks[0].id);
  }, [tracks]);

  // tracksRef 与 tracks 状态保持同步
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);

  useEffect(() => { folderInputRef.current?.setAttribute("webkitdirectory", ""); }, []);

  // 启动时自动加载历史文件夹并扫描歌曲
  // useRef 防止 React StrictMode 开发模式下 double-mount 导致重复扫描
  const autoScanned = useRef(false);
  useEffect(() => {
    if (!isTauri() || autoScanned.current) return;
    autoScanned.current = true;
    autoScanFolders();
    loadWatchFolders();
  }, []);

  // 监听 Rust 后端推送的入库事件，自动将新曲目加入列表（无需手动刷新）
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;

    listen<WatchIngestEvent>("watch-ingest", (event) => {
      const { tracks: rustTracks, errors, folder, initial } = event.payload;
      // 按文件路径去重，仅入库新增曲目
      const existing = new Set(tracksRef.current.map((t) => t.key));
      const fresh = rustTracks
        .filter((t) => !existing.has(t.path))
        .map(rustToTrack);

      if (fresh.length > 0) {
        setTracks((prev) => {
          const ex = new Set(prev.map((t) => t.key));
          return [...prev, ...fresh.filter((t) => !ex.has(t.key))];
        });
      }

      // 反馈通知（成功 / 失败状态）
      if (initial) {
        if (fresh.length > 0) showToast(`已扫描「${shortName(folder)}」，入库 ${fresh.length} 首歌曲`);
        else if (errors.length === 0) showToast(`「${shortName(folder)}」中暂无新增音频`);
      } else if (fresh.length > 0 && errors.length > 0) {
        showToast(`自动入库 ${fresh.length} 首，${errors.length} 首失败`);
      } else if (fresh.length > 0) {
        showToast(`自动入库 ${fresh.length} 首新歌曲`);
      } else if (errors.length > 0) {
        showToast(`${errors.length} 个文件入库失败`);
      }
    }).then((fn) => { if (!cancelled) unlisten = fn; else fn(); });

    return () => { cancelled = true; unlisten?.(); };
  }, []);

  async function autoScanFolders() {
    const folders: string[] = [];
    try {
      const f = await invoke<string[]>("get_scan_folders");
      folders.push(...f);
    } catch {}
    try {
      const raw = localStorage.getItem("local_music_folders");
      if (raw) {
        const local = JSON.parse(raw) as string[];
        if (Array.isArray(local)) folders.push(...local);
      }
    } catch {}
    const unique = [...new Set(folders)];
    setHistoryFolders(unique);
    if (unique.length === 0) return;

    const existing = new Set(tracks.map((t) => t.key));
    const freshList: Track[] = [];

    for (const folder of unique) {
      try {
        const raw = await invoke<RustAudioTrack[]>("scan_folder", { path: folder });
        for (const t of raw) {
          if (!existing.has(t.path)) {
            existing.add(t.path);
            freshList.push(rustToTrack(t));
          }
        }
      } catch {}
    }

    if (freshList.length > 0) {
      setTracks((prev) => [...prev, ...freshList]);
    }
  }

  async function loadHistory() {
    const folders: string[] = [];
    try { folders.push(...await invoke<string[]>("get_scan_folders")); } catch {}
    try { const r = localStorage.getItem("local_music_folders"); if (r) folders.push(...JSON.parse(r)); } catch {}
    setHistoryFolders([...new Set(folders)]);
  }

  // ── 监控文件夹加载 ──

  async function loadWatchFolders() {
    try {
      const folders = await invoke<WatchFolder[]>("get_watch_folders");
      setWatchFolders(folders);
    } catch {}
  }

  function handleSort(key: typeof libSort.key) {
    setLibSort((prev) => ({ key, asc: prev.key === key ? !prev.asc : true }));
  }

  function handleTracksAdd(raw: RustAudioTrack[]) {
    const existing = new Set(tracksRef.current.map((t) => t.key));
    const fresh = raw.filter((t) => !existing.has(t.path)).map(rustToTrack);
    if (fresh.length > 0) setTracks((prev) => [...prev, ...fresh]);
  }

  function showToast(msg: string) {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }

  function playTrack(id: string) {
    const t = tracks.find((x) => x.id === id);
    if (!t || !audioRef.current) return;
    setCurrentId(id);
    const a = audioRef.current;
    if (a.src !== t.url) a.src = t.url;
    void a.play().catch(() => {});
    // 播放统计
    setStats((prev) => {
      const item = prev[t.key] || { count: 0, lastPlayed: 0 };
      const next = { ...prev, [t.key]: { count: item.count + 1, lastPlayed: Date.now() } };
      saveStats(next);
      return next;
    });
  }
  function togglePlay() {
    const a = audioRef.current;
    if (!a || !current) return;
    if (a.paused) void a.play().catch(() => {});
    else a.pause();
  }

  const activePlaylist = playlists.find((p) => p.id === activePlaylistId);
  const playlistTracks = useMemo(() => {
    if (!activePlaylist) return [] as Track[];
    return activePlaylist.trackKeys.map((k) => tracks.find((t) => t.key === k)).filter((t): t is Track => !!t);
  }, [activePlaylist, tracks]);
  const libraryTracks = activePlaylistId ? playlistTracks : tracks;

  // 库内排序 + 搜索过滤
  const sortedLibraryTracks = useMemo(() => {
    let list = [...libraryTracks];
    if (libQuery.trim()) {
      const q = libQuery.trim().toLowerCase();
      list = list.filter((t) =>
        t.name.toLowerCase().includes(q) ||
        (t.artist || "").toLowerCase().includes(q) ||
        (t.album || "").toLowerCase().includes(q)
      );
    }
    const { key, asc } = libSort;
    list.sort((a, b) => {
      const va = key === "name" ? a.name : key === "artist" ? (a.artist || "") : key === "album" ? (a.album || "") : a.duration;
      const vb = key === "name" ? b.name : key === "artist" ? (b.artist || "") : key === "album" ? (b.album || "") : b.duration;
      if (typeof va === "string" && typeof vb === "string") return asc ? va.localeCompare(vb, "zh") : vb.localeCompare(va, "zh");
      return asc ? (va as number) - (vb as number) : (vb as number) - (va as number);
    });
    return list;
  }, [libraryTracks, libQuery, libSort]);

  function getActiveTracks(): Track[] {
    if (!activePlaylistId) return tracks;
    const pl = playlists.find((p) => p.id === activePlaylistId);
    if (!pl) return tracks;
    return pl.trackKeys.map((k) => tracks.find((t) => t.key === k)).filter((t): t is Track => !!t);
  }
  const activeTracks = getActiveTracks();
  const queueTracks = useMemo(() => queueKeys.map((k) => tracks.find((t) => t.key === k)).filter((t): t is Track => !!t), [queueKeys, tracks]);
  const topPlayed = useMemo(() => {
    return Object.entries(stats).filter(([,s]) => s.count >= 2).sort((a,b) => b[1].count - a[1].count).slice(0,6).map(([k]) => tracks.find(t => t.key === k)).filter((t): t is Track => !!t);
  }, [stats, tracks]);

  function handleEnded() {
    if (!currentId || activeTracks.length === 0 || !audioRef.current) return;
    if (mode === "loop") { audioRef.current.currentTime = 0; void audioRef.current.play().catch(() => {}); return; }
    if (mode === "random") { playTrack(activeTracks[Math.floor(Math.random() * activeTracks.length)].id); return; }
    const idx = activeTracks.findIndex((t) => t.id === currentId);
    if (idx < activeTracks.length - 1) playTrack(activeTracks[idx + 1].id);
    else setPlaying(false);
  }
  function next() {
    // 队列优先
    if (queueKeys.length > 0) {
      const [head, ...rest] = queueKeys;
      setQueueKeys(rest); saveQueueKeys(rest);
      const t = tracks.find((x) => x.key === head);
      if (t) { playTrack(t.id); return; }
    }
    if (activeTracks.length === 0 || !currentId) return;
    let n: number;
    if (mode === "random") n = Math.floor(Math.random() * activeTracks.length);
    else { const idx = activeTracks.findIndex((t) => t.id === currentId); if (idx < 0) { playTrack(activeTracks[0].id); return; } n = (idx + 1) % activeTracks.length; }
    playTrack(activeTracks[n].id);
  }
  function prev() {
    if (activeTracks.length === 0 || !currentId) return;
    const a = audioRef.current!;
    if (a.currentTime > 3) { a.currentTime = 0; return; }
    const idx = activeTracks.findIndex((t) => t.id === currentId);
    if (idx < 0) { playTrack(activeTracks[0].id); return; }
    playTrack(activeTracks[(idx - 1 + activeTracks.length) % activeTracks.length].id);
  }
  function seek(v: number) { if (audioRef.current) { audioRef.current.currentTime = v; setProgress(v); } }
  function changeVolume(v: number) { setVolume(v); if (audioRef.current) audioRef.current.volume = v; }

  function handleFiles(files: FileList | null) {
    if (!files) return;
    const audios = Array.from(files).filter(isAudioFile);
    if (audios.length === 0) { showToast("未找到音频文件"); return; }
    const existing = new Set(tracks.map((t) => t.key));
    const fresh = audios.filter((f) => !existing.has(f.name + "|" + f.size));
    if (fresh.length === 0) { showToast("这些歌曲已在列表中"); return; }
    setTracks((prev) => [...prev, ...fresh.map((f) => fileToTrack(f))]);
    showToast(`已添加 ${fresh.length} 首歌曲`);
  }
  function handleBrowserFolder(files: FileList | null) {
    if (!files) return;
    const audios = Array.from(files).filter(isAudioFile);
    if (audios.length === 0) { showToast("该文件夹中没有找到音频文件"); return; }
    const existing = new Set(tracks.map((t) => t.key));
    const fresh = audios.filter((f) => !existing.has(f.name + "|" + f.size));
    if (fresh.length === 0) { showToast("这些歌曲已在列表中"); return; }
    setTracks((prev) => [...prev, ...fresh.map((f) => fileToTrack(f, f.webkitRelativePath || undefined))]);
    showToast(`已扫描到 ${fresh.length} 首歌曲`);
  }
  async function handleTauriFolder() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const folder = await open({ directory: true, multiple: false, title: "选择音乐文件夹" });
      if (!folder || typeof folder !== "string") return;
      const raw = await invoke<RustAudioTrack[]>("scan_folder", { path: folder });
      const existing = new Set(tracks.map((t) => t.key));
      const fresh = raw.filter((t) => !existing.has(t.path)).map(rustToTrack);
      if (fresh.length === 0) { showToast("这些歌曲已在列表中"); return; }
      setTracks((prev) => [...prev, ...fresh]);
      showToast(`已扫描到 ${fresh.length} 首歌曲`);
      try { await invoke("save_scan_folder", { path: folder }); loadHistory(); } catch {}
      try {
        const raw = localStorage.getItem("local_music_folders");
        const local: string[] = raw ? JSON.parse(raw) : [];
        local.unshift(folder);
        localStorage.setItem("local_music_folders", JSON.stringify([...new Set(local)].slice(0, 20)));
      } catch {}
    } catch (e: any) { showToast(e?.toString?.() ?? "扫描失败"); }
  }

  function removeTrack(id: string) {
    const t = tracks.find((x) => x.id === id);
    if (t) URL.revokeObjectURL(t.url);
    const nextList = tracks.filter((x) => x.id !== id);
    setTracks(nextList);
    if (id === currentId) {
      if (nextList.length === 0) { setCurrentId(null); setPlaying(false); setProgress(0); setDuration(0); const a = audioRef.current; if (a) { a.pause(); a.removeAttribute("src"); } }
      else { const idx = tracks.findIndex((x) => x.id === id); playTrack(nextList[Math.min(idx, nextList.length - 1)].id); }
    }
  }
  function toggleShuffle() { setMode((m) => (m === "random" ? "order" : "random")); }
  function toggleRepeat() { setMode((m) => (m === "loop" ? "order" : "loop")); }

  function addToQueue(key: string) {
    if (queueKeys.includes(key)) { showToast("已在队列中"); return; }
    const next = [...queueKeys, key];
    setQueueKeys(next); saveQueueKeys(next);
    showToast("已添加到队列");
  }

  function updatePlaylists(next: Playlist[]) { setPlaylists(next); savePlaylists(next); }
  function createPlaylist(name: string) {
    updatePlaylists([...playlists, { id: crypto.randomUUID(), name: name.trim() || "新播放列表", trackKeys: [], createdAt: Date.now() }]);
  }
  function deletePlaylist(id: string) { if (activePlaylistId === id) setActivePlaylistId(null); updatePlaylists(playlists.filter((p) => p.id !== id)); }
  function renamePlaylist(id: string, name: string) { updatePlaylists(playlists.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p))); setRenamingId(null); }
  function removeFromPlaylist(playlistId: string, trackKey: string) { updatePlaylists(playlists.map((p) => (p.id !== playlistId ? p : { ...p, trackKeys: p.trackKeys.filter((k) => k !== trackKey) }))); }
  function moveTrackInPlaylist(playlistId: string, fromIdx: number, toIdx: number) {
    updatePlaylists(playlists.map((p) => {
      if (p.id !== playlistId) return p;
      const keys = [...p.trackKeys]; const [moved] = keys.splice(fromIdx, 1); keys.splice(toIdx, 0, moved);
      return { ...p, trackKeys: keys };
    }));
  }
  function toFrontPlaylist(playlistId: string) {
    const idx = playlists.findIndex((p) => p.id === playlistId); if (idx <= 0) return;
    const copy = [...playlists]; const [pl] = copy.splice(idx, 1); copy.unshift(pl); updatePlaylists(copy);
  }

  const hue = current ? hashHue(current.name) : 210;
  const progPct = duration > 0 ? Math.min(100, (progress / duration) * 100) : 0;
  const volPct = Math.round(volume * 100);

  return (
    <div className="sp-app" style={{ background: `linear-gradient(180deg, hsl(${hue} 38% 30%) 0%, hsl(${hue} 30% 16%) 34%, #121212 68%)` }}>
      <audio ref={audioRef} onLoadedMetadata={() => setDuration(audioRef.current?.duration ?? 0)}
        onTimeUpdate={() => setProgress(audioRef.current?.currentTime ?? 0)} onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)} onEnded={handleEnded} />
      <TitleBar />
      <div className="sp-main">
        <aside className="sp-sidebar">
          <div className="sp-logo">{IconLogo}<span className="sp-logo-text">Local Music</span></div>
          <nav className="sp-nav">
            <button className={"sp-nav-item" + (activePage === "home" ? " active" : "")} onClick={() => { setActivePage("home"); setQuery(""); }} title="首页">{IconHome} 首页</button>
            <button className={"sp-nav-item" + (activePage === "search" ? " active" : "")} onClick={() => { setActivePage("search"); setQuery(""); }} title="搜索歌曲">{IconSearch} 搜索</button>
            <button className={"sp-nav-item" + (activePage === "library" ? " active" : "")} onClick={() => { setActivePage("library"); setQuery(""); }} title="你的音乐">{IconLibrary} 你的音乐</button>
            <button className={"sp-nav-item" + (activePage === "settings" ? " active" : "")} onClick={() => { setActivePage("settings"); setQuery(""); }} title="设置">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              设置
            </button>
          </nav>
          <div className="sp-lib">
            <div className="sp-lib-head"><span>播放列表</span>
              <button className="sp-lib-add" title="新建播放列表" onClick={() => { const name = window.prompt("播放列表名称：")?.trim(); if (name) createPlaylist(name); }}>{IconPlus}</button>
            </div>
            <button className={"sp-lib-item" + (!activePlaylistId ? " active" : "")} onClick={() => setActivePlaylistId(null)}>
              <span className="sp-lib-icon">{IconNote}</span><span className="sp-lib-label">本地歌曲</span><span className="sp-lib-count">{tracks.length}</span>
            </button>
            {playlists.map((pl) => (
              <div key={pl.id} className="sp-lib-item-wrap" onDoubleClick={() => { setRenamingId(pl.id); setNewName(pl.name); }}>
                {renamingId === pl.id ? (
                  <input className="sp-lib-rename-input" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onBlur={() => renamePlaylist(pl.id, newName)} onKeyDown={(e) => { if (e.key === "Enter") renamePlaylist(pl.id, newName); if (e.key === "Escape") setRenamingId(null); }} />
                ) : (
                  <button className={"sp-lib-item" + (pl.id === activePlaylistId ? " active" : "")} onClick={() => { setActivePlaylistId(pl.id); toFrontPlaylist(pl.id); }}>
                    <span className="sp-lib-icon">{IconNote}</span><span className="sp-lib-label">{pl.name}</span><span className="sp-lib-count">{pl.trackKeys.length}</span>
                    <button className="sp-lib-item-del" title="删除播放列表" onClick={(e) => { e.stopPropagation(); if (window.confirm(`确定删除「${pl.name}」？`)) deletePlaylist(pl.id); }}>✕</button>
                  </button>
                )}
              </div>
            ))}
          </div>
          <input ref={fileInputRef} type="file" accept="audio/*" multiple hidden onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} />
          <input ref={folderInputRef} type="file" multiple hidden onChange={(e) => { handleBrowserFolder(e.target.files); e.target.value = ""; }} />
        </aside>

        <main className="sp-content">
          <header className="sp-topbar">
            {selectedGroup ? (
              <button className="sp-topbar-back" onClick={() => setSelectedGroup(null)} title="返回">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 12H5M12 19l-7-7 7-7"/>
                </svg>
              </button>
            ) : (
              <span className="sp-topbar-title">{activePage === "home" ? "首页" : activePage === "search" ? "搜索" : activePage === "player" ? "正在播放" : activePage === "settings" ? "设置" : "你的音乐"}</span>
            )}
          </header>

          {/* ---------- 首页 ---------- */}
          {activePage === "home" && (<>
            <section className="sp-hero">
              <div className={"sp-hero-cover" + (current && playing ? " pulse" : "")} style={{ background: !current?.cover ? current ? `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))` : "linear-gradient(135deg, #3a3f52, #232636)" : "#1f1f1f" }}>
                {current?.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}
              </div>
              <div className="sp-hero-info">
                <span className="sp-hero-eyebrow">{current ? (playing ? "正在播放" : "已暂停") : "本地播放列表"}</span>
                <h1 className="sp-hero-title" title={current?.name ?? ""}>{current?.name ?? "开始聆听"}</h1>
                <p className="sp-hero-meta">{current ? `本地文件 · ${tracks.length} 首歌曲` : `已导入 ${tracks.length} 首歌曲`}</p>
                <div className="sp-hero-actions"><button className="sp-play-btn" disabled={!current} onClick={togglePlay} title={playing ? "暂停" : "播放"}>{playing ? IconPauseSm : IconPlaySm}</button></div>
              </div>
            </section>
            {tracks.length > 0 && (<>
              <h2 className="sp-section-title">最近添加</h2>
              <div className="sp-grid">
                {tracks.slice(-8).reverse().map((t) => (
                  <div key={t.id} className="sp-card" onClick={() => playTrack(t.id)}>
                    <div className="sp-card-cover" style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}>
                      {t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}
                      <span className="sp-card-play">{t.id === currentId && playing ? IconPauseSm : IconPlaySm}</span>
                    </div>
                    <div className="sp-card-name" title={t.relPath || t.name}>{t.name}</div>
                    <div className="sp-card-meta">{t.artist ?? "本地文件"}</div>
                  </div>
                ))}
              </div>
            </>)}
            {topPlayed.length > 0 && (<>
              <h2 className="sp-section-title">最常播放</h2>
              <div className="sp-grid">
                {topPlayed.map((t) => (
                  <div key={t.id} className="sp-card" onClick={() => playTrack(t.id)}>
                    <div className="sp-card-cover" style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}>
                      {t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}
                      <span className="sp-card-play">{t.id === currentId && playing ? IconPauseSm : IconPlaySm}</span>
                    </div>
                    <div className="sp-card-name" title={t.relPath || t.name}>{t.name}</div>
                    <div className="sp-card-meta">{stats[t.key]?.count ?? 0} 次播放</div>
                  </div>
                ))}
              </div>
            </>)}
            {tracks.length === 0 && (
              <div className="sp-page-empty">
                <div className="sp-empty-icon">{IconNote}</div>
                <p style={{ color: "#fff", margin: "14px 0 6px", fontSize: 16, fontWeight: 700 }}>还没有歌曲</p>
                <span style={{ color: "#b3b3b3", fontSize: 13 }}>前往「你的音乐」页面导入本地音频文件</span>
                <button className="sp-empty-btn" style={{ marginTop: 16 }} onClick={() => setActivePage("library")}>{IconLibrary} 去导入音乐</button>
              </div>
            )}
          </>)}

          {/* ---------- 搜索 ---------- */}
          {activePage === "search" && (<>
            <div className="sp-search-page"><div className="sp-search-big">{IconSearch}<input autoFocus type="text" placeholder="搜索本地歌曲" value={query} onChange={(e) => setQuery(e.target.value)} />{query && <button className="sp-search-clear" onClick={() => setQuery("")}>✕</button>}</div></div>
            {query && (
              <div className="sp-search-results">
                <div className="sp-table-head"><span className="sp-col-idx">#</span><span className="sp-col-title">标题</span><span className="sp-col-dur">时长</span><span className="sp-col-del" /></div>
                <div className="sp-tracklist">
                  {filtered.length === 0 && <div className="sp-empty" style={{ minHeight: 160 }}><p>没有找到与「{query}」匹配的歌曲</p></div>}
                  {filtered.map((t, i) => (<div key={t.id} className={"sp-track" + (t.id === currentId ? " active" : "")} onClick={() => playTrack(t.id)}>
                    <span className="sp-col-idx">{t.id === currentId ? IconBars : <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>}</span>
                    <span className="sp-col-title"><span className="sp-track-art" style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}>{t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}</span>
                      <span className="sp-track-name" title={t.relPath || t.name}>{t.name}</span></span>
                    <span className="sp-col-dur">{formatTime(t.duration)}</span>
                    <span className="sp-col-del"><button className="sp-queue-add" title="添加到队列" onClick={(e) => { e.stopPropagation(); addToQueue(t.key); }}>+</button><button className="sp-del-btn" title="删除" onClick={(e) => { e.stopPropagation(); removeTrack(t.id); }}>{IconTrash}</button></span>
                  </div>))}
                </div>
              </div>
            )}
            {!query && <div className="sp-page-empty" style={{ justifyContent: "flex-start", paddingTop: 60 }}><p style={{ color: "#b3b3b3", fontSize: 14 }}>输入歌曲名称开始搜索</p></div>}
          </>)}

          {/* ---------- 设置 ---------- */}
          {activePage === "settings" && (
            <Settings
              watchFolders={watchFolders}
              historyFolders={historyFolders}
              tracks={tracks}
              lyricSize={lyricSize}
              onWatchFoldersChange={setWatchFolders}
              onHistoryFoldersChange={setHistoryFolders}
              onTracksAdd={handleTracksAdd}
              onLyricSizeChange={setLyricSize}
              onToast={showToast}
            />
          )}

          {/* ---------- 你的音乐 ---------- */}
          {activePage === "library" && (
            <section className="sp-library">
              {!selectedGroup && (
              <>
              {/* ── 精简头部：仅搜索 + 核心操作 ── */}
              <div className="sp-lib-header">
                <div className="sp-lib-search">
                  {IconSearch}
                  <input type="text" placeholder="搜索歌曲、艺术家、专辑..." value={libQuery} onChange={(e) => setLibQuery(e.target.value)} />
                  {libQuery && <button className="sp-lib-search-clear" onClick={() => setLibQuery("")}>✕</button>}
                </div>
                <div className="sp-lib-actions">
                  <button className="sp-add-btn" onClick={() => fileInputRef.current?.click()}>{IconPlus} 添加</button>
                  <button className="sp-folder-btn" onClick={() => { isTauri() ? handleTauriFolder() : folderInputRef.current?.click(); }}>{IconFolder} 扫描</button>
                </div>
              </div>

              {/* ── 可折叠面板 ── */}
              {queueKeys.length > 0 && (
                <div className="sp-lib-section">
                  <div className="sp-lib-section-head" onClick={() => setQueueExpanded(!queueExpanded)}>
                    <span className={"sp-lib-section-arrow" + (queueExpanded ? " open" : "")}>▶</span>
                    待播队列 <span className="sp-lib-section-badge">{queueKeys.length}</span>
                  </div>
                  {queueExpanded && (
                    <div className="sp-lib-section-body">
                      {queueTracks.map((t, i) => (
                        <div key={t.id} className="sp-queue-item" style={{margin:0,borderRadius:4,padding:"3px 8px"}}>
                          <span className="sp-queue-idx">{i + 1}</span>
                          <span className="sp-queue-name" title={t.relPath || t.name}>{t.name}</span>
                          <button className="sp-del-btn" style={{opacity:1,width:22,height:22}} onClick={() => { const n = [...queueKeys]; n.splice(i,1); setQueueKeys(n); saveQueueKeys(n); }}>{IconTrash}</button>
                        </div>
                      ))}
                      <button className="sp-outline-btn" style={{fontSize:10,padding:"3px 10px",marginTop:6}} onClick={() => { setQueueKeys([]); saveQueueKeys([]); }}>清空队列</button>
                    </div>
                  )}
                </div>
              )}
              </>)}
              {/* ── 视图选项卡 ── */}
              {!selectedGroup && (
              <div className="sp-view-tabs">
                {([["all","全部"],["artists","艺术家"],["albums","专辑"],["folders","文件夹"]] as [typeof libraryView, string][]).map(([v, label]) => (
                  <button key={v} className={"sp-view-tab" + (libraryView === v ? " active" : "")} onClick={() => { setLibraryView(v); setSelectedGroup(null); }}>
                    {label}
                    <span className="sp-view-tab-badge">
                      {v==="all"?tracks.length:v==="artists"?new Set(tracks.map(t=>t.artist||"未知")).size:v==="albums"?new Set(tracks.map(t=>t.album||"未知")).size:new Set(tracks.map(t=>t.relPath?.split(/[/\\]/).slice(0,-1).join('/')||'/')).size}
                    </span>
                  </button>
                ))}
              </div>
              )}

              {/* ── 曲目列表 ── */}
              {libraryView === "all" && !selectedGroup && (
                tracks.length === 0 ? (
                  <div className="sp-page-empty">
                    <div className="sp-empty-icon">{IconNote}</div>
                    <p style={{color:"#fff",margin:"14px 0 6px",fontSize:16,fontWeight:700}}>还没有歌曲</p>
                    <span style={{color:"#b3b3b3",fontSize:13}}>扫描文件夹或选择音乐文件导入</span>
                    <div className="sp-empty-actions">
                      <button className="sp-empty-btn" onClick={() => { isTauri() ? handleTauriFolder() : folderInputRef.current?.click(); }}>{IconFolder} 扫描文件夹</button>
                      <button className="sp-empty-btn ghost" onClick={() => fileInputRef.current?.click()}>{IconPlus} 添加音乐</button>
                    </div>
                  </div>
                ) : (
                  <div className="sp-table" style={{padding:0}}>
                    {activePlaylist && (
                      <div className="sp-pl-header" style={{padding:"6px 0 10px"}}>
                        <span className="sp-pl-name">{activePlaylist.name}</span>
                        <span className="sp-pl-count">{playlistTracks.length} 首</span>
                        {playlistTracks.length===0 && <span className="sp-pl-hint">从下方歌曲添加到列表</span>}
                      </div>
                    )}
                    <div className="sp-table-head">
                      <span className="sp-col-idx">#</span>
                      <span className={"sp-col-sortable" + (libSort.key==="name"?" sp-sort-ind active":"")} onClick={() => handleSort("name")}>标题
                        {libSort.key==="name" && <span className={"sp-sort-ind active"}>{libSort.asc ? "▲" : "▼"}</span>}
                        {libSort.key!=="name" && <span className="sp-sort-ind">▲</span>}
                      </span>
                      <span className={"sp-col-sortable" + (libSort.key==="artist"?" sp-sort-ind active":"")} onClick={() => handleSort("artist")}>艺术家
                        {libSort.key==="artist" && <span className={"sp-sort-ind active"}>{libSort.asc ? "▲" : "▼"}</span>}
                        {libSort.key!=="artist" && <span className="sp-sort-ind">▲</span>}
                      </span>
                      <span className={"sp-col-sortable" + (libSort.key==="album"?" sp-sort-ind active":"")} onClick={() => handleSort("album")}>专辑
                        {libSort.key==="album" && <span className={"sp-sort-ind active"}>{libSort.asc ? "▲" : "▼"}</span>}
                        {libSort.key!=="album" && <span className="sp-sort-ind">▲</span>}
                      </span>
                      <span className={"sp-col-sortable sp-col-dur" + (libSort.key==="duration"?" sp-sort-ind active":"")} onClick={() => handleSort("duration")}>时长
                        {libSort.key==="duration" && <span className={"sp-sort-ind active"}>{libSort.asc ? "▲" : "▼"}</span>}
                        {libSort.key!=="duration" && <span className="sp-sort-ind">▲</span>}
                      </span>
                      {activePlaylist && <span className="sp-col-sort" />}
                      <span className="sp-col-del" />
                    </div>
                    <div className="sp-tracklist" style={{padding:"4px 0 20px"}}>
                      {activePlaylist && playlistTracks.length===0 && tracks.length>0 && (
                        <div className="sp-empty" style={{minHeight:100,padding:20}}>
                          <p style={{fontSize:14}}>此列表暂无歌曲</p>
                          <span style={{fontSize:12}}>点击 + 添加到当前列表</span>
                        </div>
                      )}
                      {sortedLibraryTracks.map((t, i) => (
                        <div key={t.id} className={"sp-track" + (t.id===currentId?" active":"")} onClick={() => playTrack(t.id)}>
                          <span className="sp-col-idx">
                            {t.id===currentId ? IconBars : <><span className="sp-track-num">{i+1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>}
                          </span>
                          <span className="sp-col-title">
                            <span className="sp-track-art" style={{background:t.cover?"#1f1f1f":`linear-gradient(135deg,hsl(${hashHue(t.name)} 70% 50%),hsl(${hashHue(t.name)+45} 70% 36%))`}}>
                              {t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}
                            </span>
                            <span className="sp-track-name" title={t.relPath||t.name}>{t.name}</span>
                          </span>
                          <span className="sp-col-artist" title={t.artist||"未知艺术家"}>{t.artist||"未知艺术家"}</span>
                          <span className="sp-col-album" title={t.album||"未知专辑"}>{(t.album||"未知专辑")}</span>
                          <span className="sp-col-dur">{formatTime(t.duration)}</span>
                          {activePlaylist && (
                            <span className="sp-col-sort">
                              <button className="sp-sort-btn" title="上移" disabled={i===0} onClick={(e)=>{e.stopPropagation();moveTrackInPlaylist(activePlaylist.id,i,i-1);}}>▲</button>
                              <button className="sp-sort-btn" title="下移" disabled={i===playlistTracks.length-1} onClick={(e)=>{e.stopPropagation();moveTrackInPlaylist(activePlaylist.id,i,i+1);}}>▼</button>
                            </span>
                          )}
                          <span className="sp-col-del">
                            {activePlaylist ? (
                              <><button className="sp-queue-add" title="添加到队列" onClick={(e)=>{e.stopPropagation();addToQueue(t.key);}}>+</button>
                              <button className="sp-del-btn" style={{opacity:1}} title="移出列表" onClick={(e)=>{e.stopPropagation();removeFromPlaylist(activePlaylist.id,t.key);}}>{IconTrash}</button></>
                            ) : (
                              <><button className="sp-queue-add" title="添加到队列" onClick={(e)=>{e.stopPropagation();addToQueue(t.key);}}>+</button>
                              <button className="sp-del-btn" title="删除" onClick={(e)=>{e.stopPropagation();removeTrack(t.id);}}>{IconTrash}</button></>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              )}
              {libraryView !== "all" && !selectedGroup && <ArtistsAlbumsView view={libraryView} tracks={tracks} onSelect={(view, key) => { setSelectedGroup(key); setLibraryView(view); }} />}
              {selectedGroup && libraryView === "artists" && (
                <ArtistDetail
                  artistName={selectedGroup}
                  tracks={tracks.filter((t) => (t.artist || "未知艺术家") === selectedGroup)}
                  currentId={currentId}
                  onPlay={playTrack}
                  removeTrack={removeTrack}
                  addToQueue={addToQueue}
                  onShuffle={toggleShuffle}
                />
              )}
              {selectedGroup && libraryView === "albums" && (
                <AlbumDetail
                  albumName={selectedGroup}
                  tracks={tracks.filter((t) => (t.album || "未知专辑") === selectedGroup)}
                  currentId={currentId}
                  onPlay={playTrack}
                  removeTrack={removeTrack}
                  addToQueue={addToQueue}
                  onShuffle={toggleShuffle}
                />
              )}
            </section>
          )}
        </main>
      </div>

      {/* ---------- 底部播放栏 ---------- */}
      <footer className="sp-playerbar">
        <div className="sp-now" onClick={() => { if (current) setActivePage("player"); }} title={current ? "点击展开全屏播放" : ""}>
          <div className="sp-now-cover" style={{ background: !current?.cover ? current ? `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))` : "linear-gradient(135deg, #3a3f52, #232636)" : "#1f1f1f" }}>{current?.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}</div>
          <div className="sp-now-info"><div className="sp-now-name" title={current?.name ?? ""}>{current?.name ?? "未选择歌曲"}</div><div className="sp-now-sub">{current ? (playing ? "正在播放" : "已暂停") : "本地文件"}</div></div>
        </div>
        <div className="sp-ctrl">
          <div className="sp-ctrl-btns">
            <button className={"sp-icon-btn" + (mode === "random" ? " on" : "")} title="随机播放" onClick={toggleShuffle}>{IconShuffle}</button>
            <button className="sp-icon-btn" title="上一首" disabled={!current} onClick={prev}>{IconPrev}</button>
            <button className="sp-main-play" title={playing ? "暂停" : "播放"} disabled={!current} onClick={togglePlay}>{playing ? IconPause : IconPlay}</button>
            <button className="sp-icon-btn" title="下一首" disabled={!current} onClick={next}>{IconNext}</button>
            <button className={"sp-icon-btn" + (mode === "loop" ? " on" : "")} title={mode === "loop" ? "单曲循环" : "顺序播放"} onClick={toggleRepeat}>{mode === "loop" ? IconRepeatOne : IconRepeat}</button>
          </div>
          <div className="sp-progress"><span className="sp-time">{formatTime(progress)}</span><input type="range" className="sp-slider" min={0} max={duration || 0} step={0.1} value={Math.min(progress, duration || 0)} disabled={!current} style={{ background: `linear-gradient(90deg, #1DB954 ${progPct}%, #4d4d4d ${progPct}%)` }} onChange={(e) => seek(Number(e.target.value))} /><span className="sp-time">{formatTime(duration)}</span></div>
        </div>
        <div className="sp-right"><div className="sp-volume">{IconVolume}<input type="range" className="sp-slider" min={0} max={1} step={0.01} value={volume} style={{ background: `linear-gradient(90deg, #1DB954 ${volPct}%, #4d4d4d ${volPct}%)` }} onChange={(e) => changeVolume(Number(e.target.value))} /></div></div>
      </footer>

      {/* 全屏播放 */}
      {activePage === "player" && current && (
        <div className="sp-now-playing">
          <div data-tauri-drag-region className="tb sp-now-drag" />
          {current?.cover && (
            <div className="sp-now-bg">
              <img src={current.cover} alt="" />
            </div>
          )}
          <div className="sp-now-overlay" />
          <button className="sp-now-back" onClick={() => setActivePage("home")} title="收起">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
          {current.lyrics && (
            <div className="sp-lyric-controls">
              <button className="sp-lyric-size-btn" disabled={lyricSize <= 12} onClick={() => setLyricSize((s) => Math.max(12, s - 2))}>
                <svg width="12" height="12" viewBox="0 0 12 12"><text x="6" y="10" text-anchor="middle" fill="currentColor" font-size="10" font-weight="600" font-family="inherit">A</text></svg>
                <span style={{fontSize:8,lineHeight:1}}>-</span>
              </button>
              <span className="sp-lyric-size-label">{lyricSize}</span>
              <button className="sp-lyric-size-btn" disabled={lyricSize >= 32} onClick={() => setLyricSize((s) => Math.min(32, s + 2))}>
                <svg width="12" height="12" viewBox="0 0 12 12"><text x="6" y="10" text-anchor="middle" fill="currentColor" font-size="7" font-weight="600" font-family="inherit">A</text></svg>
                <span style={{fontSize:8,lineHeight:1}}>+</span>
              </button>
            </div>
          )}
          <div className="sp-now-right">
            <div className="sp-now-cover-lg" style={{ background: current.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))` }}>{current.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}</div>
            <div className="sp-now-details"><h2 className="sp-now-title-lg" title={current.name}>{current.name}</h2><p className="sp-now-artist-lg">{current.artist ?? "本地文件"}</p></div>
            <div className="sp-now-progress"><span className="sp-time">{formatTime(progress)}</span><input type="range" className="sp-slider" min={0} max={duration || 0} step={0.1} value={Math.min(progress, duration || 0)} style={{ background: `linear-gradient(90deg, #1DB954 ${progPct}%, #4d4d4d ${progPct}%)` }} onChange={(e) => seek(Number(e.target.value))} /><span className="sp-time">{formatTime(duration)}</span></div>
            <div className="sp-now-ctrls">
              <button className={"sp-icon-btn" + (mode === "random" ? " on" : "")} onClick={toggleShuffle}>{IconShuffle}</button>
              <button className="sp-icon-btn" onClick={prev}>{IconPrev}</button>
              <button className="sp-main-play" onClick={togglePlay}>{playing ? IconPause : IconPlay}</button>
              <button className="sp-icon-btn" onClick={next}>{IconNext}</button>
              <button className={"sp-icon-btn" + (mode === "loop" ? " on" : "")} onClick={toggleRepeat}>{mode === "loop" ? IconRepeatOne : IconRepeat}</button>
            </div>
          </div>
          <div className="sp-now-lyrics" key={current.id}>{current.lyrics ? <LyricsView text={current.lyrics} currentTime={progress} onSeek={seek} fontSize={lyricSize} /> : (<div className="sp-now-no-lyrics"><p>暂无歌词</p><span>请将同名 .lrc 文件放入歌曲目录</span></div>)}</div>
        </div>
      )}
      {toast && <div className="sp-toast">{toast}</div>}
    </div>
  );
}
