import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Track, Playlist, RustAudioTrack, PlayMode, WatchFolder, WatchIngestEvent, PlayerProgressEvent, PlayHistoryEntry, ResumeState, ReadTagResult, LyricLine, OnlineTrack, SourceScript } from "../types";
import { hashHue, isTauri, isAudioFile, fileToTrack, rustToTrack, shortName, loadPlaylists, savePlaylists, loadStats, saveStats, loadQueueKeys, saveQueueKeys, loadPlayHistory, savePlayHistory, dedupeIdentity, filterNewRustTracks, loadVolume, saveVolume, loadLyricSize, saveLyricSize, loadPlayMode, savePlayMode, parseLyrics, loadFadeInMs, saveFadeInMs, loadCrossfadeMs, saveCrossfadeMs, onlineToTrack } from "../lib/utils";
import { applyKaraokeTiming, fetchOnlineLyric } from "../lib/lyrics";
import { loadSources, resolveOnlineLyric, resolveOnlineUrl } from "../lib/sources";
import { sourceRunner } from "../lib/sourceRunner";
import { TitleBar } from "./TitleBar";
import { Settings } from "./Settings";
import { Sidebar } from "./Sidebar";
import { HomeView } from "./HomeView";
import { SearchView } from "./SearchView";
import { PlaylistsView } from "./PlaylistsView";
import { LibraryView } from "./LibraryView";
import { PlayerBar } from "./PlayerBar";
import { QueuePopup } from "./QueuePopup";
import { NowPlaying } from "./NowPlaying";
import { TagEditor } from "./TagEditor";
import { TrackInfoPopup } from "./TrackInfoPopup";
import "./MusicPlayer.css";

export function MusicPlayer() {
  const [tracks, setTracks] = useState<Track[]>([]);
  // 在线曲目（会话级）：搜索结果播放/加入队列时登记，供 current/队列/切歌查找
  const [onlineTracks, setOnlineTracks] = useState<Track[]>([]);
  // 在线搜索结果与搜索状态（搜索页「在线」tab）
  const [onlineResults, setOnlineResults] = useState<OnlineTrack[]>([]);
  const [onlineSearching, setOnlineSearching] = useState(false);
  // 音源脚本列表（设置页管理；加载成功的参与在线取链/歌词）
  const [sourceScripts, setSourceScripts] = useState<SourceScript[]>([]);
  // 在线曲目的原始搜索信息（取链/歌词需要 songId/hash/source 等字段）
  const onlineMetaRef = useRef<Map<string, OnlineTrack>>(new Map());
  // 在线曲目已解析的实际音质（key 见 onlineKey；取链后记录，供列表/队列/播放条徽标展示）
  const onlineQualityRef = useRef<Map<string, string>>(new Map());
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(loadVolume);
  const [mode, setMode] = useState<PlayMode>(loadPlayMode);
  // 淡入/交叉淡化时长（毫秒，0 = 关闭），持久化并同步给 Rust 播放器
  const [fadeInMs, setFadeInMs] = useState(loadFadeInMs);
  const [crossfadeMs, setCrossfadeMs] = useState(loadCrossfadeMs);
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null);
  const [activePage, setActivePage] = useState<"home" | "search" | "playlists" | "library" | "player" | "settings">("home");
  // 进入全屏播放页前的来源页，返回时恢复（避免总是跳回首页）
  const [playerReturnPage, setPlayerReturnPage] = useState<"home" | "search" | "playlists" | "library" | "settings">("home");
  const [historyFolders, setHistoryFolders] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>(loadPlaylists);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [lyricSize, setLyricSize] = useState(loadLyricSize);
  // 当前曲目歌词行（嵌入标签或在线获取）；null 表示暂无
  const [lyricLines, setLyricLines] = useState<LyricLine[] | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  // 当前歌词来源："embedded" | "netease" | "kugou"，null 表示无歌词
  const [lyricSource, setLyricSource] = useState<string | null>(null);
  // 当前歌词的可保存 LRC 文本（在线获取的完整文本，供写回嵌入标签）
  const [lyricRaw, setLyricRaw] = useState<string | null>(null);
  const [libraryView, setLibraryView] = useState<"all" | "artists" | "albums" | "folders" | "history">("all");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [queueKeys, setQueueKeys] = useState<string[]>(loadQueueKeys);
  const [stats, setStats] = useState<Record<string, { count: number; lastPlayed: number }>>(loadStats);
  const [watchFolders, setWatchFolders] = useState<WatchFolder[]>([]);
  // 上次播放位置恢复：resumeRef 保存后端读到的记录，resumeLoaded 防止与自动播放竞态
  const resumeRef = useRef<ResumeState | null>(null);
  const [resumeLoaded, setResumeLoaded] = useState(false);
  // 标签编辑器：null 关闭，非空为要编辑的曲目 key 列表（多首 = 批量）
  const [tagEditorKeys, setTagEditorKeys] = useState<string[] | null>(null);
  // 歌曲详细信息弹窗：null 关闭
  const [infoTrackKey, setInfoTrackKey] = useState<string | null>(null);
  // 播放历史（最近播放，最新在前）
  const [playHistory, setPlayHistory] = useState<PlayHistoryEntry[]>(loadPlayHistory);
  // 撤销栈：{ label, undo }，undo 闭包捕获操作前的状态快照
  const [undoStack, setUndoStack] = useState<{ label: string; undo: () => void }[]>([]);
  // 撤销栈的实时镜像，避免 performUndo 读到陈旧闭包
  const undoStackRef = useRef(undoStack);

  // 库页面状态
  const [libSort, setLibSort] = useState<{ key: "name" | "artist" | "album" | "duration"; asc: boolean }>({ key: "name", asc: true });
  const [queueOpen, setQueueOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  // 始终持有最新 tracks，供 watch-ingest 事件回调做去重判断（避免闭包陈旧值）
  const tracksRef = useRef<Track[]>([]);
  // 播放结束事件回调：始终指向最新的 handleEnded（避免事件监听闭包陈旧）
  const handleEndedRef = useRef<() => void>(() => {});

  const current = tracks.find((t) => t.id === currentId) ?? onlineTracks.find((t) => t.id === currentId) ?? null;
  /** 当前在线曲目已解析的音质（本地曲目无此概念） */
  const currentQuality = current?.online ? onlineQualityRef.current.get(current.key) : undefined;
  const infoTrack = infoTrackKey ? tracks.find((t) => t.key === infoTrackKey) ?? null : null;

  /** 跨本地/在线查找曲目（在线曲目仅存于会话内 onlineTracks） */
  const findTrack = (id: string): Track | undefined =>
    tracks.find((t) => t.id === id) ?? onlineTracks.find((t) => t.id === id);
  const findTrackByKey = (key: string): Track | undefined =>
    tracks.find((t) => t.key === key) ?? onlineTracks.find((t) => t.key === key);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tracks;
    // 标题 / 艺术家 / 专辑 任一命中即显示，标题命中优先排序
    return tracks
      .filter((t) =>
        t.name.toLowerCase().includes(q) ||
        (t.artist ?? "").toLowerCase().includes(q) ||
        (t.album ?? "").toLowerCase().includes(q))
      .sort((a, b) => {
        const rank = (t: Track) =>
          t.name.toLowerCase().startsWith(q) ? 0
          : t.name.toLowerCase().includes(q) ? 1
          : (t.artist ?? "").toLowerCase().startsWith(q) ? 2
          : (t.artist ?? "").toLowerCase().includes(q) ? 3
          : 4;
        return rank(a) - rank(b);
      });
  }, [tracks, query]);

  // 启动时读取上次播放位置；恢复优先于自动播放第一首
  useEffect(() => {
    if (!isTauri()) { setResumeLoaded(true); return; }
    invoke<ResumeState | null>("get_resume_state")
      .then((s) => {
        if (s && typeof s === "object" && typeof (s as ResumeState).path === "string") {
          resumeRef.current = s as ResumeState;
        }
      })
      .catch(() => {})
      .finally(() => setResumeLoaded(true));
  }, []);

  useEffect(() => {
    if (!currentId && tracks.length > 0 && isTauri() && resumeLoaded) {
      const resume = resumeRef.current;
      if (resume) {
        const resumeTrack = tracks.find((t) => t.key === resume.path);
        if (resumeTrack) resumePlayback(resumeTrack, resume);
        else playTrack(tracks[0].id);
      } else {
        playTrack(tracks[0].id);
      }
    }
  }, [tracks, resumeLoaded]);

  // tracksRef 与 tracks 状态保持同步
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);

  // 当前曲目歌词：嵌入标签优先；在线曲目先试音源脚本歌词，再回落在线歌词接口
  useEffect(() => {
    const t = current;
    if (!t) {
      setLyricLines(null);
      setLyricSource(null);
      setLyricRaw(null);
      setLyricsLoading(false);
      return;
    }
    if (t.lyrics) {
      setLyricsLoading(false);
      setLyricLines(applyKaraokeTiming(parseLyrics(t.lyrics), t.duration));
      setLyricSource("embedded");
      setLyricRaw(t.lyrics ?? null);
      return;
    }
    let cancelled = false;
    setLyricsLoading(true);
    const meta = t.online ? onlineMetaRef.current.get(t.id) : undefined;
    const task = meta
      ? resolveOnlineLyric(meta).then((res) => {
          if (res) {
            const script = sourceScripts.find((s) => s.id === res.sourceId);
            return {
              lines: applyKaraokeTiming(parseLyrics(res.lyric), t.duration),
              source: script?.name ?? "音源脚本",
              raw: res.lyric,
            };
          }
          return fetchOnlineLyric(t);
        })
      : fetchOnlineLyric(t);
    void task.then((res) => {
      if (cancelled) return;
      setLyricsLoading(false);
      if (res) {
        setLyricLines(res.lines);
        setLyricSource(res.source);
        setLyricRaw(res.raw);
      } else {
        setLyricLines(null);
        setLyricSource(null);
        setLyricRaw(null);
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.key, current?.lyrics, sourceScripts]);

  // undoStackRef 与 undoStack 保持同步
  useEffect(() => { undoStackRef.current = undoStack; }, [undoStack]);

  useEffect(() => { folderInputRef.current?.setAttribute("webkitdirectory", ""); }, []);

  // 启动时自动加载历史文件夹并扫描歌曲
  // useRef 防止 React StrictMode 开发模式下 double-mount 导致重复扫描
  const autoScanned = useRef(false);
  useEffect(() => {
    if (!isTauri() || autoScanned.current) return;
    autoScanned.current = true;
    autoScanFolders();
    loadWatchFolders();
    // 将持久化的音量与淡入淡出配置同步到 rodio 后端
    void playerInvoke("player_set_volume", { volume });
    void playerInvoke("player_set_fade_config", { fadeInMs, crossfadeMs });
  }, []);

  // 启动时加载音源脚本并启用（加载失败的跳过，不阻断其他音源）
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void (async () => {
      const scripts = await loadSources();
      if (cancelled) return;
      setSourceScripts(scripts);
      sourceRunner.setScripts(scripts);
      for (const s of scripts) {
        if (!s.enabled) continue;
        try {
          const sources = await sourceRunner.loadScript(s);
          if (cancelled) return;
          if (sources) {
            setSourceScripts((prev) => prev.map((x) => (x.id === s.id ? { ...x, sources: sources as SourceScript["sources"] } : x)));
          }
        } catch {
          // 加载失败的音源不参与取链
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 监听 Rust 后端推送的入库事件，自动将新曲目加入列表（无需手动刷新）
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;

    listen<WatchIngestEvent>("watch-ingest", (event) => {
      const { tracks: rustTracks, errors, folder, initial } = event.payload;
      // 跨来源去重（磁盘路径 + 浏览器「文件名|大小」），仅入库新增曲目
      const fresh = filterNewRustTracks(rustTracks, tracksRef.current).map(rustToTrack);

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

  // 监听 rodio 后端播放进度与结束事件（进度/时长/播放态由后端驱动）
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const unlisteners: (() => void)[] = [];

    listen<PlayerProgressEvent>("player-progress", (event) => {
      const p = event.payload;
      setProgress(p.position);
      if (p.duration > 0) setDuration(p.duration);
      setPlaying(p.playing);
    }).then((fn) => { if (!cancelled) unlisteners.push(fn); else fn(); });

    listen("player-ended", () => handleEndedRef.current()).then((fn) => { if (!cancelled) unlisteners.push(fn); else fn(); });

    listen<string>("player-error", (event) => {
      showToast(event.payload || "播放失败");
    }).then((fn) => { if (!cancelled) unlisteners.push(fn); else fn(); });

    return () => { cancelled = true; unlisteners.forEach((fn) => fn()); };
  }, []);

  // 每次渲染后将最新的 handleEnded 写入 ref，供事件监听调用
  useEffect(() => { handleEndedRef.current = handleEnded; });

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

    let currentTracks = tracks;
    const freshList: Track[] = [];

    for (const folder of unique) {
      try {
        const raw = await invoke<RustAudioTrack[]>("scan_folder", { path: folder });
        // 跨来源去重：路径 + 浏览器「文件名|大小」；跨文件夹累积判重
        const fresh = filterNewRustTracks(raw, currentTracks);
        freshList.push(...fresh.map(rustToTrack));
        currentTracks = [...currentTracks, ...fresh.map(rustToTrack)];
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
    const fresh = filterNewRustTracks(raw, tracksRef.current).map(rustToTrack);
    if (fresh.length > 0) setTracks((prev) => [...prev, ...fresh]);
  }

  const showToast = useCallback((msg: string, undo?: () => void) => {
    setToast({ msg, undo });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  /** 登记可撤销操作：undo 闭包捕获操作前的状态快照 */
  function pushUndo(label: string, undo: () => void) {
    setUndoStack((prev) => [...prev.slice(-19), { label, undo }]);
  }

  /** 执行最近一次撤销并弹出提示 */
  function performUndo() {
    const stack = undoStackRef.current;
    const last = stack[stack.length - 1];
    if (!last) return;
    last.undo();
    setUndoStack(stack.slice(0, -1));
    showToast(`已撤销：${last.label}`);
  }

  /** 统一封装播放命令调用：失败时弹出提示，避免静默失败 */
  const playerInvoke = useCallback(async (cmd: string, args?: Record<string, unknown>, errMsg?: string) => {
    try {
      await invoke(cmd, args);
    } catch (e: any) {
      showToast(errMsg ?? (e?.toString?.() ?? `${cmd} 调用失败`));
    }
  }, [showToast]);

  function playTrack(id: string) {
    const t = findTrack(id);
    if (!t) return;
    if (!isTauri()) { showToast("播放需要桌面应用"); return; }
    setCurrentId(id);
    setProgress(0);
    if (t.duration > 0) setDuration(t.duration);
    if (t.online) {
      if (t.url) {
        // 已取链：直接流式播放（crossfade 由后端 PlayUrl 处理），不记历史/统计
        void playerInvoke("player_play_url", { url: t.url, duration: t.duration, start: 0, play: true }, "无法播放该歌曲");
        return;
      }
      // 队列/自动续播路径：登记时尚未取链，先解析再播放
      const meta = onlineMetaRef.current.get(t.id);
      if (!meta) { showToast("无法播放该歌曲：缺少在线信息"); return; }
      void resolveOnlineUrl(meta)
        .then(({ url, quality }) => {
          onlineQualityRef.current.set(t.key, quality);
          setOnlineTracks((prev) => prev.map((x) => (x.id === t.id ? { ...x, url } : x)));
          void playerInvoke("player_play_url", { url, duration: t.duration, start: 0, play: true }, "无法播放该歌曲");
        })
        .catch((e: any) => { showToast(e?.toString?.() ?? "获取播放链接失败"); });
      return;
    }
    // 交由 rodio 后端解码播放（path 即磁盘路径）
    void playerInvoke("player_play", { path: t.key, start: 0, play: true }, "无法播放该文件");
    // 播放历史：最新在前，同曲目刷新时间，最多保留 50 条
    setPlayHistory((prev) => {
      const next = [{ key: t.key, playedAt: Date.now() }, ...prev.filter((h) => h.key !== t.key)].slice(0, 50);
      savePlayHistory(next);
      return next;
    });
    // 播放统计
    setStats((prev) => {
      const item = prev[t.key] || { count: 0, lastPlayed: 0 };
      const next = { ...prev, [t.key]: { count: item.count + 1, lastPlayed: Date.now() } };
      saveStats(next);
      return next;
    });
  }

  /** 登记在线曲目到会话列表（重复 songId 不重复登记），返回对应的 Track */
  function registerOnlineTrack(t: OnlineTrack, url = ""): Track {
    const track = onlineToTrack(t, url);
    onlineMetaRef.current.set(track.id, t);
    setOnlineTracks((prev) => (prev.some((x) => x.key === track.key) ? prev : [...prev, track]));
    return track;
  }

  /** 播放在线搜索结果：音源脚本取链（内置网易云接口兜底），再走统一播放流程 */
  async function playOnlineTrack(t: OnlineTrack) {
    if (!isTauri()) { showToast("播放需要桌面应用"); return; }
    let url: string;
    let quality: string;
    try {
      ({ url, quality } = await resolveOnlineUrl(t));
    } catch (e: any) {
      showToast(e?.toString?.() ?? "获取播放链接失败");
      return;
    }
    const track = registerOnlineTrack(t, url);
    onlineQualityRef.current.set(track.key, quality);
    playTrack(track.id);
  }

  /** 在线搜索结果加入队列（先登记，队列面板即可显示） */
  function addOnlineToQueue(t: OnlineTrack) {
    const track = registerOnlineTrack(t);
    addToQueue(track.key);
  }

  /** 在线搜索结果设为下一首播放（先登记） */
  function playOnlineNext(t: OnlineTrack) {
    const track = registerOnlineTrack(t);
    playNext(track.key);
  }

  /** 播放整个在线列表（歌单）：注册全部曲目，第一首直接播，其余依次入队 */
  function playOnlineAll(list: OnlineTrack[]) {
    if (list.length === 0) { showToast("该歌单暂无歌曲"); return; }
    const [first, ...rest] = list;
    let next = queueKeys;
    for (const t of rest) {
      const track = registerOnlineTrack(t);
      if (!next.includes(track.key)) next = [...next, track.key];
    }
    setQueueKeys(next);
    saveQueueKeys(next);
    void playOnlineTrack(first);
    showToast(`开始播放「${first.name}」${rest.length > 0 ? `及 ${rest.length} 首` : ""}`);
  }

  /** 在线搜索（网易云）；失败返回空列表并由调用方提示 */
  const onlineSearchSeq = useRef(0);
  const searchOnline = useCallback(async (q: string): Promise<OnlineTrack[]> => {
    if (!isTauri()) return [];
    const seq = ++onlineSearchSeq.current;
    setOnlineSearching(true);
    try {
      return await invoke<OnlineTrack[]>("search_online", { query: q, page: 1, limit: 30 });
    } catch (e: any) {
      showToast(e?.toString?.() ?? "在线搜索失败");
      return [];
    } finally {
      // 只在最后一次请求完成时收起「搜索中」提示
      if (seq === onlineSearchSeq.current) setOnlineSearching(false);
    }
  }, [showToast]);
  /** 恢复上次播放位置：载入曲目并按保存位置续播（playing=false 时仅载入不播放） */
  function resumePlayback(t: Track, resume: ResumeState) {
    // 文件时长已变化（被替换等）时从头播放
    const start = t.duration > 0 && resume.position >= t.duration - 3 ? 0 : resume.position;
    setCurrentId(t.id);
    setProgress(start);
    if (t.duration > 0) setDuration(t.duration);
    // 恢复播放不重复计入播放历史/统计
    void playerInvoke("player_play", { path: t.key, start, play: resume.playing }, "恢复播放失败");
  }

  function togglePlay() {
    if (!current) return;
    if (!isTauri()) { showToast("播放需要桌面应用"); return; }
    if (playing) void playerInvoke("player_pause", undefined, "暂停失败");
    else void playerInvoke("player_resume", undefined, "恢复播放失败");
  }

  /** 标签保存后重新读取并就地更新曲库条目 */
  async function refreshTrackTags(paths: string[]) {
    for (const p of paths) {
      try {
        const r = await invoke<ReadTagResult>("read_tag", { path: p });
        if (!r) continue;
        setTracks((prev) => prev.map((t) => {
          if (t.key !== p) return t;
          const title = r.title ?? "";
          const artist = r.artist ?? "";
          return {
            ...t,
            name: artist ? `${artist} - ${title}` : title || t.name,
            artist: r.artist ?? undefined,
            album: r.album ?? undefined,
            cover: r.cover ?? undefined,
            lyrics: r.lyrics ?? undefined,
          };
        }));
      } catch { /* 单个读取失败忽略 */ }
    }
  }

  /** 文件按标签重命名后：更新曲目路径与所有引用该路径的状态 */
  function handleTrackRenamed(oldPath: string, newPath: string) {
    setTracks((prev) => prev.map((t) => {
      if (t.key !== oldPath) return t;
      const newName = newPath.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, "") ?? t.name;
      return { ...t, key: newPath, relPath: newPath, url: convertFileSrc(newPath), name: newName };
    }));
    setPlaylists((prev) => {
      const next = prev.map((pl) => ({ ...pl, trackKeys: pl.trackKeys.map((k) => (k === oldPath ? newPath : k)) }));
      savePlaylists(next);
      return next;
    });
    setQueueKeys((prev) => {
      const next = prev.map((k) => (k === oldPath ? newPath : k));
      saveQueueKeys(next);
      return next;
    });
    setPlayHistory((prev) => {
      const next = prev.map((h) => (h.key === oldPath ? { ...h, key: newPath } : h));
      savePlayHistory(next);
      return next;
    });
    setStats((prev) => {
      const next: Record<string, { count: number; lastPlayed: number }> = {};
      for (const [k, v] of Object.entries(prev)) next[k === oldPath ? newPath : k] = v;
      saveStats(next);
      return next;
    });
    // 重读新路径标签，刷新名称/封面显示
    void refreshTrackTags([newPath]);
  }

  const activePlaylist = playlists.find((p) => p.id === activePlaylistId);
  const playlistTracks = useMemo(() => {
    if (!activePlaylist) return [] as Track[];
    return activePlaylist.trackKeys.map((k) => tracks.find((t) => t.key === k)).filter((t): t is Track => !!t);
  }, [activePlaylist, tracks]);
  const libraryTracks = activePlaylistId ? playlistTracks : tracks;

  // 库内排序（搜索由独立「搜索」页承担，此处仅排序）
  const sortedLibraryTracks = useMemo(() => {
    const list = [...libraryTracks];
    const { key, asc } = libSort;
    list.sort((a, b) => {
      const va = key === "name" ? a.name : key === "artist" ? (a.artist || "") : key === "album" ? (a.album || "") : a.duration;
      const vb = key === "name" ? b.name : key === "artist" ? (b.artist || "") : key === "album" ? (b.album || "") : b.duration;
      if (typeof va === "string" && typeof vb === "string") return asc ? va.localeCompare(vb, "zh") : vb.localeCompare(va, "zh");
      return asc ? (va as number) - (vb as number) : (vb as number) - (va as number);
    });
    return list;
  }, [libraryTracks, libSort]);

  function getActiveTracks(): Track[] {
    if (!activePlaylistId) return tracks;
    const pl = playlists.find((p) => p.id === activePlaylistId);
    if (!pl) return tracks;
    return pl.trackKeys.map((k) => tracks.find((t) => t.key === k)).filter((t): t is Track => !!t);
  }
  const activeTracks = getActiveTracks();
  const queueTracks = useMemo(() => queueKeys.map((k) => findTrackByKey(k)).filter((t): t is Track => !!t), [queueKeys, tracks, onlineTracks]);
  const topPlayed = useMemo(() => {
    return Object.entries(stats).filter(([,s]) => s.count >= 2).sort((a,b) => b[1].count - a[1].count).slice(0,6).map(([k]) => tracks.find(t => t.key === k)).filter((t): t is Track => !!t);
  }, [stats, tracks]);
  // 最近播放（按历史顺序，最新在前）
  const recentTracks = useMemo(() => {
    return playHistory.map((h) => tracks.find((t) => t.key === h.key)).filter((t): t is Track => !!t);
  }, [playHistory, tracks]);

  /** 随机模式下选下一首：列表多于一首时排除当前曲目，避免立即重复 */
  function randomNextId(): string {
    if (activeTracks.length === 0) return "";
    if (activeTracks.length === 1) return activeTracks[0].id;
    const candidates = activeTracks.filter((t) => t.id !== currentId);
    return candidates[Math.floor(Math.random() * candidates.length)].id;
  }

  /**
   * 队列游标：续播队列中「当前曲目之后」的下一首。
   * 当前不在队列时取队首；已是队列末位返回 null（交给正常模式）。
   * 队列本身不消费，保留为持久列表（与多数播放器的播放队列一致）。
   */
  function nextQueueKey(): string | null {
    if (queueKeys.length === 0) return null;
    if (!current) return queueKeys[0];
    const idx = queueKeys.indexOf(current.key);
    if (idx < 0) return queueKeys[0];
    return idx + 1 < queueKeys.length ? queueKeys[idx + 1] : null;
  }

  function handleEnded() {
    if (!currentId || activeTracks.length === 0) return;
    // 队列优先：续播队列中的下一首（不消费队列）
    const nextKey = nextQueueKey();
    if (nextKey) {
      const t = findTrackByKey(nextKey);
      if (t) { playTrack(t.id); return; }
    }
    // 单曲循环：曲目已播完被移出队列，需重新 append 播放
    if (mode === "loop") { playTrack(currentId); return; }
    // 在线曲目不在本地列表中：不自动跳转到本地列表，播完即停
    if (current?.online) { setPlaying(false); return; }
    if (mode === "random") { const id = randomNextId(); if (id) playTrack(id); return; }
    const idx = activeTracks.findIndex((t) => t.id === currentId);
    if (idx < activeTracks.length - 1) playTrack(activeTracks[idx + 1].id);
    else setPlaying(false);
  }
  function next() {
    // 队列优先：续播队列中的下一首（不消费队列）
    const nextKey = nextQueueKey();
    if (nextKey) {
      const t = findTrackByKey(nextKey);
      if (t) { playTrack(t.id); return; }
    }
    if (activeTracks.length === 0 || !currentId) return;
    // 在线曲目不在本地列表中：不参与本地列表的下一首（队列优先已处理）
    if (current?.online) return;
    let n: number;
    if (mode === "random") { const id = randomNextId(); if (id) { playTrack(id); return; } n = 0; }
    else { const idx = activeTracks.findIndex((t) => t.id === currentId); if (idx < 0) { playTrack(activeTracks[0].id); return; } n = (idx + 1) % activeTracks.length; }
    playTrack(activeTracks[n].id);
  }
  function prev() {
    if (activeTracks.length === 0 || !currentId) return;
    if (progress > 3) { seek(0); return; }
    // 在线曲目不在本地列表中：不参与本地列表的上一首
    if (current?.online) return;
    const idx = activeTracks.findIndex((t) => t.id === currentId);
    if (idx < 0) { playTrack(activeTracks[0].id); return; }
    playTrack(activeTracks[(idx - 1 + activeTracks.length) % activeTracks.length].id);
  }
  const seek = useCallback((v: number) => {
    setProgress(v);
    if (isTauri()) void playerInvoke("player_seek", { pos: v });
  }, [playerInvoke]);
  function changeVolume(v: number) {
    setVolume(v);
    saveVolume(v);
    if (isTauri()) void playerInvoke("player_set_volume", { volume: v });
  }

  /** 调整淡入时长（毫秒）并同步后端 */
  function changeFadeIn(v: number) {
    setFadeInMs(v);
    saveFadeInMs(v);
    if (isTauri()) void playerInvoke("player_set_fade_config", { fadeInMs: v, crossfadeMs });
  }

  /** 调整交叉淡化时长（毫秒，0 = 关闭）并同步后端 */
  function changeCrossfade(v: number) {
    setCrossfadeMs(v);
    saveCrossfadeMs(v);
    if (isTauri()) void playerInvoke("player_set_fade_config", { fadeInMs, crossfadeMs: v });
  }

  /** 调整歌词字号并持久化 */
  function changeLyricSize(v: number) {
    setLyricSize(v);
    saveLyricSize(v);
  }

  /**
   * 手动获取在线歌词（播放页按钮/空态入口）：
   * 绕过会话缓存强制重新请求；成功覆盖当前显示并提示，失败保持原状并提示。
   */
  async function fetchLyricForCurrent() {
    const t = current;
    if (!t) return;
    setLyricsLoading(true);
    try {
      const res = await fetchOnlineLyric(t, true);
      if (res) {
        setLyricLines(res.lines);
        setLyricSource(res.source);
        setLyricRaw(res.raw);
        showToast(res.source === "kugou" ? "已获取在线歌词（酷狗）" : "已获取在线歌词（网易云）");
      } else {
        showToast("未找到在线歌词");
      }
    } finally {
      setLyricsLoading(false);
    }
  }

  /** 把当前在线歌词写回音频文件的嵌入歌词标签 */
  async function saveLyricToTag() {
    const t = current;
    if (!t || !lyricRaw) return;
    if (t.online) { showToast("在线歌曲没有本地文件，无法保存到标签"); return; }
    try {
      await invoke("write_tag", { path: t.key, request: { lyrics: lyricRaw } });
      showToast("已保存到歌曲标签");
      setLyricSource("embedded");
      await refreshTrackTags([t.key]);
    } catch (e: any) {
      showToast(e?.toString?.() ?? "保存到标签失败");
    }
  }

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
      // 跨来源去重（路径 + 浏览器「文件名|大小」）
      const fresh = filterNewRustTracks(raw, tracks).map(rustToTrack);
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

  /** 批量删除曲目（可撤销）；若含当前曲目则自动切歌/停止 */
  function removeTracks(ids: string[], label = "恢复删除的歌曲") {
    const removed = tracks.filter((t) => ids.includes(t.id));
    if (removed.length === 0) return;
    // 函数式恢复：被删曲目插回头部，期间新增的曲目保留
    pushUndo(label, () => setTracks((prev) => [...removed, ...prev.filter((t) => !removed.some((r) => r.id === t.id))]));
    // 注意：不在此处 revokeObjectURL —— 撤销会恢复曲目，提前 revoke 会导致
    // 浏览器模式下恢复后的曲目无法播放/显示封面（objectURL 已失效）。
    // 浏览器模式仅用于开发预览，objectURL 由页面生命周期兜底释放。
    const nextList = tracks.filter((t) => !ids.includes(t.id));
    setTracks(nextList);
    if (currentId && ids.includes(currentId)) {
      if (nextList.length === 0) {
        setCurrentId(null); setPlaying(false); setProgress(0); setDuration(0);
        if (isTauri()) void playerInvoke("player_stop");
      } else {
        // 播放原位置之后第一个仍存在的曲目，否则回退到之前最后一首（避免跳歌）
        const idx = tracks.findIndex((x) => x.id === currentId);
        const after = tracks.slice(idx + 1).find((t) => !ids.includes(t.id));
        const before = [...tracks.slice(0, idx)].reverse().find((t) => !ids.includes(t.id));
        const nextTrack = after ?? before;
        if (nextTrack) playTrack(nextTrack.id);
      }
    }
  }
  function removeTrack(id: string) {
    const t = tracks.find((x) => x.id === id);
    removeTracks([id], t ? `恢复「${t.name}」` : "恢复删除的歌曲");
  }

  /** 删除重复歌曲：当前作用域（全部曲库或当前播放列表）按 艺术家+标题 去重，保留首次出现 */
  function dedupeTracks() {
    if (activePlaylistId) {
      const pl = playlists.find((p) => p.id === activePlaylistId);
      if (!pl) return;
      const seen = new Set<string>();
      const kept: string[] = [];
      for (const k of pl.trackKeys) {
        const t = tracks.find((x) => x.key === k);
        const id = dedupeIdentity(t ?? { name: k, artist: undefined });
        if (!seen.has(id)) { seen.add(id); kept.push(k); }
      }
      const removedCount = pl.trackKeys.length - kept.length;
      if (removedCount === 0) { showToast("没有重复歌曲"); return; }
      // 函数式恢复：被去重的 key 插回，期间新增的 key 保留
      pushUndo(`恢复播放列表「${pl.name}」`, () => setPlaylists((prev) => prev.map((p) => p.id !== pl.id ? p : { ...p, trackKeys: [...pl.trackKeys, ...p.trackKeys.filter((k) => !pl.trackKeys.includes(k))] })));
      updatePlaylists(playlists.map((p) => (p.id === pl.id ? { ...p, trackKeys: kept } : p)));
      showToast(`已删除 ${removedCount} 首重复歌曲`, performUndo);
    } else {
      const seen = new Set<string>();
      const removeIds: string[] = [];
      for (const t of tracks) {
        const id = dedupeIdentity(t);
        if (seen.has(id)) removeIds.push(t.id);
        else seen.add(id);
      }
      if (removeIds.length === 0) { showToast("没有重复歌曲"); return; }
      removeTracks(removeIds, "恢复删除的重复歌曲");
      showToast(`已删除 ${removeIds.length} 首重复歌曲`, performUndo);
    }
  }
  function toggleShuffle() { setMode((m) => { const n: PlayMode = m === "random" ? "order" : "random"; savePlayMode(n); return n; }); }
  function toggleRepeat() { setMode((m) => { const n: PlayMode = m === "loop" ? "order" : "loop"; savePlayMode(n); return n; }); }

  function addToQueue(key: string) {
    if (queueKeys.includes(key)) { showToast("已在队列中"); return; }
    const next = [...queueKeys, key];
    setQueueKeys(next); saveQueueKeys(next);
    showToast("已添加到队列");
  }

  /**
   * 设为下一首播放：当前曲目在队列中时插入到其后，否则插入队首。
   * 队列保留不消费，播放时由 nextQueueKey 顺序续播。
   */
  function playNext(key: string) {
    const filtered = queueKeys.filter((k) => k !== key);
    const curIdx = current ? filtered.indexOf(current.key) : -1;
    const next = curIdx >= 0
      ? [...filtered.slice(0, curIdx + 1), key, ...filtered.slice(curIdx + 1)]
      : [key, ...filtered];
    setQueueKeys(next); saveQueueKeys(next);
    showToast("已设为下一首播放");
  }

  /** 移除队列项（可撤销） */
  function removeQueueItem(idx: number) {
    const keys = [...queueKeys];
    const [removed] = keys.splice(idx, 1);
    if (!removed) return;
    pushUndo("恢复队列项", () => {
      setQueueKeys((prev) => {
        const n = [...prev]; n.splice(Math.min(idx, n.length), 0, removed);
        saveQueueKeys(n);
        return n;
      });
    });
    setQueueKeys(keys); saveQueueKeys(keys);
  }

  /** 清空队列（可撤销） */
  function clearQueue() {
    if (queueKeys.length === 0) return;
    const cleared = queueKeys;
    pushUndo("恢复清空的队列", () => {
      setQueueKeys((prev) => {
        const restored = [...cleared, ...prev.filter((k) => !cleared.includes(k))];
        saveQueueKeys(restored);
        return restored;
      });
    });
    setQueueKeys([]); saveQueueKeys([]);
    showToast("已清空队列", performUndo);
  }

  /** 清除播放历史（带确认，不可撤销） */
  function clearPlayHistory() {
    if (playHistory.length === 0) { showToast("暂无播放历史"); return; }
    if (!window.confirm("确定清除全部播放历史？此操作不可撤销。")) return;
    setPlayHistory([]); savePlayHistory([]);
    showToast("已清除播放历史");
  }

  /** 清除播放统计（带确认，不可撤销） */
  function clearStats() {
    if (Object.keys(stats).length === 0) { showToast("暂无播放统计"); return; }
    if (!window.confirm("确定清除全部播放统计？此操作不可撤销。")) return;
    setStats({}); saveStats({});
    showToast("已清除播放统计");
  }

  /** 设置页清空队列：队列为空时给出反馈 */
  function clearQueueFromSettings() {
    if (queueKeys.length === 0) { showToast("队列已为空"); return; }
    clearQueue();
  }

  /** 直接播放队列中的某首：保留在队列中，仅切换播放（列表高亮当前曲目） */
  function playFromQueue(key: string) {
    const t = findTrackByKey(key);
    if (t) playTrack(t.id);
  }

  function updatePlaylists(next: Playlist[]) { setPlaylists(next); savePlaylists(next); }
  function createPlaylist(name: string) {
    updatePlaylists([...playlists, { id: crypto.randomUUID(), name: name.trim() || "新播放列表", trackKeys: [], createdAt: Date.now() }]);
  }
  function deletePlaylist(id: string) {
    const pl = playlists.find((p) => p.id === id);
    if (!pl) return;
    pushUndo(`恢复播放列表「${pl.name}」`, () => {
      // 函数式恢复：被删列表追加回末尾，期间新建的列表保留；若删除时正选中则恢复选中
      setPlaylists((prev) => [...prev, pl]);
      if (activePlaylistId === id) setActivePlaylistId(id);
    });
    if (activePlaylistId === id) setActivePlaylistId(null);
    updatePlaylists(playlists.filter((p) => p.id !== id));
    showToast(`已删除播放列表「${pl.name}」`, performUndo);
  }
  function renamePlaylist(id: string, name: string) { updatePlaylists(playlists.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p))); setRenamingId(null); }
  function removeFromPlaylist(playlistId: string, trackKey: string) {
    const pl = playlists.find((p) => p.id === playlistId);
    if (!pl) return;
    const origIdx = pl.trackKeys.indexOf(trackKey);
    // 函数式恢复：key 插回原位置，期间新增的 key 保留
    pushUndo(`恢复「${pl.name}」中的歌曲`, () => {
      setPlaylists((prev) => prev.map((p) => {
        if (p.id !== playlistId) return p;
        const keys = [...p.trackKeys];
        if (keys.includes(trackKey)) return p;
        keys.splice(Math.min(origIdx, keys.length), 0, trackKey);
        return { ...p, trackKeys: keys };
      }));
    });
    updatePlaylists(playlists.map((p) => (p.id !== playlistId ? p : { ...p, trackKeys: p.trackKeys.filter((k) => k !== trackKey) })));
    showToast("已从列表移除", performUndo);
  }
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

  // 全局键盘快捷键：空格播放/暂停，←/→ 快进/快退
  // 不传依赖数组，每次渲染都绑定最新闭包；输入框/可编辑区域不拦截
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (current) togglePlay();
      } else if (e.key === "Escape" && queueOpen) {
        // 队列面板打开时 Esc 关闭（输入框内不拦截，见上方 tag 判断）
        setQueueOpen(false);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (current) seek(Math.max(0, progress - 5));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (current) seek(Math.min(progress + 5, duration > 0 ? duration : progress + 5));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="sp-app" style={{ background: `linear-gradient(180deg, hsl(${hue} 38% 30%) 0%, hsl(${hue} 30% 16%) 34%, #121212 68%)` }}>
      <TitleBar />
      <div className="sp-main">
        <Sidebar
          activePage={activePage}
          playlists={playlists}
          activePlaylistId={activePlaylistId}
          renamingId={renamingId}
          newName={newName}
          trackCount={tracks.length}
          recentActive={activePage === "library" && libraryView === "history"}
          onNavigate={(page) => {
            setActivePage(page); setQuery("");
            // 「你的音乐」与「最近播放」独立导航：从最近播放切回时回到全部视图
            if (page === "library" && libraryView === "history") {
              setLibraryView("all"); setSelectedGroup(null);
            }
          }}
          onSelectPlaylist={setActivePlaylistId}
          onCreatePlaylist={createPlaylist}
          onRenamePlaylist={renamePlaylist}
          onDeletePlaylist={deletePlaylist}
          onToFront={toFrontPlaylist}
          onStartRename={(id, name) => { setRenamingId(id); setNewName(name); }}
          onNewNameChange={setNewName}
          onCancelRename={() => setRenamingId(null)}
          onOpenRecent={() => { setActivePage("library"); setLibraryView("history"); setSelectedGroup(null); }}
        />
        <input ref={fileInputRef} type="file" accept="audio/*" multiple hidden onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} />
        <input ref={folderInputRef} type="file" multiple hidden onChange={(e) => { handleBrowserFolder(e.target.files); e.target.value = ""; }} />
        <main className="sp-content">
          <header className="sp-topbar">
            {selectedGroup ? (
              <button className="sp-topbar-back" onClick={() => setSelectedGroup(null)} title="返回">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 12H5M12 19l-7-7 7-7"/>
                </svg>
              </button>
            ) : (
              <span className="sp-topbar-title">{activePage === "home" ? "首页" : activePage === "search" ? "搜索" : activePage === "playlists" ? "歌单" : activePage === "player" ? "正在播放" : activePage === "settings" ? "设置" : "你的音乐"}</span>
            )}
          </header>

          {/* ---------- 首页 ---------- */}
          {activePage === "home" && (
            <HomeView
              tracks={tracks}
              current={current}
              playing={playing}
              hue={hue}
              topPlayed={topPlayed}
              stats={stats}
              onPlay={playTrack}
              onTogglePlay={togglePlay}
              onPrev={prev}
              onNext={next}
              onGoLibrary={() => setActivePage("library")}
            />
          )}

          {/* ---------- 搜索 ---------- */}
          {activePage === "search" && (
            <SearchView
              query={query}
              filtered={filtered}
              currentId={currentId}
              onlineResults={onlineResults}
              onlineSearching={onlineSearching}
              onQueryChange={setQuery}
              onSearchOnline={searchOnline}
              onOnlineResultsChange={setOnlineResults}
              onPlay={playTrack}
              onPlayOnline={(t) => void playOnlineTrack(t)}
              onAddToQueue={addToQueue}
              onAddToQueueOnline={addOnlineToQueue}
              onPlayNext={playNext}
              onPlayNextOnline={playOnlineNext}
              onRemoveTrack={removeTrack}
              qualityOf={(key) => onlineQualityRef.current.get(key)}
            />
          )}

          {/* ---------- 歌单 ----------
              常驻渲染（隐藏而非卸载）：进入播放页再返回时不丢浏览状态、不重复请求 */}
          <div style={{ display: activePage === "playlists" ? "contents" : "none" }}>
            <PlaylistsView
              currentId={currentId}
              onPlayOnline={(t) => void playOnlineTrack(t)}
              onPlayOnlineAll={playOnlineAll}
              onAddOnlineToQueue={addOnlineToQueue}
              onToast={showToast}
              qualityOf={(key) => onlineQualityRef.current.get(key)}
            />
          </div>

          {/* ---------- 设置 ---------- */}
          {activePage === "settings" && (
            <Settings
              watchFolders={watchFolders}
              historyFolders={historyFolders}
              tracks={tracks}
              lyricSize={lyricSize}
              mode={mode}
              fadeInMs={fadeInMs}
              crossfadeMs={crossfadeMs}
              sourceScripts={sourceScripts}
              onSourceScriptsChange={setSourceScripts}
              onModeChange={(m) => { setMode(m); savePlayMode(m); }}
              onFadeInChange={changeFadeIn}
              onCrossfadeChange={changeCrossfade}
              onClearHistory={clearPlayHistory}
              onClearStats={clearStats}
              onClearQueue={clearQueueFromSettings}
              onWatchFoldersChange={setWatchFolders}
              onHistoryFoldersChange={setHistoryFolders}
              onTracksAdd={handleTracksAdd}
              onLyricSizeChange={changeLyricSize}
              onToast={showToast}
            />
          )}

          {/* ---------- 你的音乐 ---------- */}
          {activePage === "library" && (
            <LibraryView
              tracks={tracks}
              currentId={currentId}
              activePlaylist={activePlaylist}
              playlists={playlists}
              activePlaylistId={activePlaylistId}
              playlistTracks={playlistTracks}
              sortedLibraryTracks={sortedLibraryTracks}
              recentTracks={recentTracks}
              libSort={libSort}
              libraryView={libraryView}
              selectedGroup={selectedGroup}
              onSort={handleSort}
              onViewChange={setLibraryView}
              onSelectGroup={(view, key) => { setSelectedGroup(key); setLibraryView(view); }}
              onBack={() => setSelectedGroup(null)}
              onSelectPlaylist={(id) => { setActivePlaylistId(id); setLibraryView("all"); setSelectedGroup(null); }}
              onCreatePlaylistTab={() => {
                const name = `新建播放列表 ${playlists.length + 1}`;
                createPlaylist(name);
                showToast(`已创建「${name}」`);
              }}
              onPlay={playTrack}
              onRemoveTrack={removeTrack}
              onAddToQueue={addToQueue}
              onPlayNext={playNext}
              onDedupe={dedupeTracks}
              onMoveInPlaylist={moveTrackInPlaylist}
              onRemoveFromPlaylist={removeFromPlaylist}
              onToggleShuffle={toggleShuffle}
              onScanFolder={() => { if (isTauri()) handleTauriFolder(); else folderInputRef.current?.click(); }}
              onAddFiles={() => fileInputRef.current?.click()}
              onEditTags={setTagEditorKeys}
              onShowInfo={setInfoTrackKey}
            />
          )}

        </main>
      </div>

      {/* ---------- 底部播放栏 ---------- */}
      <PlayerBar        current={current}
        quality={currentQuality}
        playing={playing}
        mode={mode}
        progress={progress}
        duration={duration}
        volume={volume}
        hue={hue}
        queueOpen={queueOpen}
        onOpenPlayer={() => { if (current) { setPlayerReturnPage(activePage === "player" ? "home" : activePage); setActivePage("player"); } }}
        onTogglePlay={togglePlay}
        onPrev={prev}
        onNext={next}
        onSeek={seek}
        onVolume={changeVolume}
        onToggleShuffle={toggleShuffle}
        onToggleRepeat={toggleRepeat}
        onToggleQueue={() => setQueueOpen((v) => !v)}
      />

      {/* 播放队列弹出面板 */}
      {queueOpen && (
        <QueuePopup
          queueKeys={queueKeys}
          queueTracks={queueTracks}
          current={current}
          playing={playing}
          hue={hue}
          qualityOf={(key) => onlineQualityRef.current.get(key)}
          onClose={() => setQueueOpen(false)}
          onPlayFromQueue={playFromQueue}
          onRemoveQueueItem={removeQueueItem}
          onClearQueue={clearQueue}
        />
      )}

      {/* 全屏播放 */}
      {activePage === "player" && current && (
        <NowPlaying
          current={current}
          quality={currentQuality}
          playing={playing}
          mode={mode}
          progress={progress}
          duration={duration}
          lyricSize={lyricSize}
          hue={hue}
          lyricLines={lyricLines}
          lyricsLoading={lyricsLoading}
          lyricSource={lyricSource}
          onBack={() => setActivePage(playerReturnPage)}
          onTogglePlay={togglePlay}
          onPrev={prev}
          onNext={next}
          onSeek={seek}
          onToggleShuffle={toggleShuffle}
          onToggleRepeat={toggleRepeat}
          onLyricSizeChange={changeLyricSize}
          onFetchLyric={() => void fetchLyricForCurrent()}
          onSaveLyric={() => void saveLyricToTag()}
        />
      )}
      {toast && (
        <div className="sp-toast">
          <span>{toast.msg}</span>
          {toast.undo && (
            <button
              className="sp-toast-undo"
              onClick={() => { const u = toast.undo; setToast(null); u?.(); }}
            >撤销</button>
          )}
        </div>
      )}

      {/* 标签编辑器（单曲 / 批量） */}
      {tagEditorKeys && (
        <TagEditor
          keys={tagEditorKeys}
          tracks={tracks}
          onClose={() => setTagEditorKeys(null)}
          onSaved={(paths) => { void refreshTrackTags(paths); }}
          onRenamed={handleTrackRenamed}
          onToast={showToast}
        />
      )}

      {/* 歌曲详细信息 */}
      {infoTrack && (
        <TrackInfoPopup
          track={infoTrack}
          stats={stats[infoTrack.key]}
          onClose={() => setInfoTrackKey(null)}
          onToast={showToast}
        />
      )}
    </div>
  );
}
