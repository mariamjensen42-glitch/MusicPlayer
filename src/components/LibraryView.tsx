import { useEffect, useRef, useState } from "react";
import type { Playlist, Track } from "../types";
import { formatTime, hashHue } from "../lib/utils";
import { ArtistsAlbumsView } from "./ArtistsAlbumsView";
import { ArtistDetail } from "./ArtistDetail";
import { AlbumDetail } from "./AlbumDetail";
import { GroupTrackList } from "./GroupTrackList";
import { IconFolder, IconNote, IconPlus, IconBars, IconPlaySm } from "./icons";
import { buildTrackMenu, TrackContextMenu, type TrackMenuState } from "./TrackContextMenu";

export type LibraryViewMode = "all" | "artists" | "albums" | "folders" | "history";
export type LibrarySortKey = "name" | "artist" | "album" | "duration";

interface LibraryViewProps {
  tracks: Track[];
  currentId: string | null;
  activePlaylist: Playlist | undefined;
  playlists: Playlist[];
  activePlaylistId: string | null;
  playlistTracks: Track[];
  sortedLibraryTracks: Track[];
  recentTracks: Track[];
  libSort: { key: LibrarySortKey; asc: boolean };
  libraryView: LibraryViewMode;
  selectedGroup: string | null;
  onSort: (key: LibrarySortKey) => void;
  onViewChange: (v: LibraryViewMode) => void;
  onSelectGroup: (view: LibraryViewMode, key: string) => void;
  onBack: () => void;
  onSelectPlaylist: (id: string | null) => void;
  onCreatePlaylistTab: () => void;
  onPlay: (id: string) => void;
  onRemoveTrack: (id: string) => void;
  onAddToQueue: (key: string) => void;
  onPlayNext: (key: string) => void;
  onDedupe: () => void;
  onMoveInPlaylist: (playlistId: string, fromIdx: number, toIdx: number) => void;
  onRemoveFromPlaylist: (playlistId: string, trackKey: string) => void;
  onToggleShuffle: () => void;
  onScanFolder: () => void;
  onAddFiles: () => void;
  /** 打开标签编辑器:传入曲目 key 列表(多首 = 批量编辑) */
  onEditTags: (keys: string[]) => void;
  /** 显示歌曲详细信息 */
  onShowInfo: (key: string) => void;
}

const VIEW_TABS: [LibraryViewMode, string][] = [
  ["all", "全部"],
  ["artists", "艺术家"],
  ["albums", "专辑"],
  ["folders", "文件夹"],
];

function sortIndicator(active: boolean, asc: boolean) {
  return active ? (asc ? "▲" : "▼") : "▲";
}

export function LibraryView(props: LibraryViewProps) {
  const {
    tracks, currentId, activePlaylist, playlists, activePlaylistId, playlistTracks,
    sortedLibraryTracks, recentTracks, libSort, libraryView, selectedGroup,
    onSort, onViewChange, onSelectGroup, onBack,
    onSelectPlaylist, onCreatePlaylistTab,
    onPlay, onRemoveTrack, onAddToQueue, onPlayNext, onDedupe,
    onMoveInPlaylist, onRemoveFromPlaylist,
    onToggleShuffle, onScanFolder, onAddFiles, onEditTags, onShowInfo,
  } = props;

  // 批量编辑标签:勾选模式
  const [editMode, setEditMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // 右键菜单
  const [menu, setMenu] = useState<TrackMenuState | null>(null);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openBatchEditor() {
    const ids = [...selectedIds];
    const keys = ids
      .map((id) => tracks.find((t) => t.id === id)?.key)
      .filter((k): k is string => !!k);
    if (keys.length > 0) {
      onEditTags(keys);
      setEditMode(false);
      setSelectedIds(new Set());
    }
  }

  // 「⋯」更多操作菜单
  const [showMore, setShowMore] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setShowMore(false);
    }
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  /** 曲目行（全部/历史/播放列表共用）：左键播放，右键弹出操作菜单 */
  function trackRow(t: Track, i: number, opts: { inPlaylist?: boolean; total?: number } = {}) {
    const { inPlaylist = false, total } = opts;
    return (
      <div
        key={t.id}
        className={"sp-track" + (t.id === currentId ? " active" : "")}
        onClick={editMode ? () => toggleSelect(t.id) : () => onPlay(t.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({
            x: e.clientX,
            y: e.clientY,
            items: buildTrackMenu({
              track: t,
              onPlay: () => onPlay(t.id),
              onPlayNext: () => onPlayNext(t.key),
              onAddToQueue: () => onAddToQueue(t.key),
              onShowInfo: () => onShowInfo(t.key),
              onEditTags: () => onEditTags([t.key]),
              ...(inPlaylist && activePlaylist
                ? {
                    onMoveUp: () => onMoveInPlaylist(activePlaylist.id, i, i - 1),
                    onMoveDown: () => onMoveInPlaylist(activePlaylist.id, i, i + 1),
                    onRemoveFromPlaylist: () => onRemoveFromPlaylist(activePlaylist.id, t.key),
                    moveUpDisabled: i === 0,
                    moveDownDisabled: total !== undefined && i === total - 1,
                  }
                : { onRemove: () => onRemoveTrack(t.id) }),
            }),
          });
        }}
      >
        <span className="sp-col-idx">
          {editMode ? (
            <input type="checkbox" className="sp-check" checked={selectedIds.has(t.id)} onChange={() => toggleSelect(t.id)} onClick={(e) => e.stopPropagation()} />
          ) : (
            t.id === currentId ? IconBars : <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>
          )}
        </span>
        <span className="sp-col-title">
          <span className="sp-track-art" style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg,hsl(${hashHue(t.name)} 70% 50%),hsl(${hashHue(t.name) + 45} 70% 36%))` }}>
            {t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}
          </span>
          <span className="sp-track-name" title={t.relPath || t.name}>{t.name}</span>
        </span>
        <span className="sp-col-artist" title={t.artist || "未知艺术家"}>{t.artist || "未知艺术家"}</span>
        <span className="sp-col-album" title={t.album || "未知专辑"}>{t.album || "未知专辑"}</span>
        <span className="sp-col-dur">{formatTime(t.duration)}</span>
        {inPlaylist && activePlaylist && <span className="sp-col-sort" />}
        <span className="sp-col-del" />
      </div>
    );
  }

  return (
    <section className="sp-library">
      {!selectedGroup && libraryView !== "history" && (
      <>
      {/* ── 播放列表标签页 + 更多操作 ── */}
      <div className="sp-pl-tabs">
        <button className={"sp-pl-tab" + (!activePlaylistId ? " active" : "")} onClick={() => onSelectPlaylist(null)} title="全部曲目">
          全部曲目<span className="sp-view-tab-badge">{tracks.length}</span>
        </button>
        {playlists.map((pl) => (
          <button key={pl.id} className={"sp-pl-tab" + (activePlaylistId === pl.id ? " active" : "")} onClick={() => onSelectPlaylist(pl.id)} title={pl.name}>
            {pl.name}<span className="sp-view-tab-badge">{pl.trackKeys.length}</span>
          </button>
        ))}
        <button className="sp-pl-tab-add" title="新建播放列表" onClick={onCreatePlaylistTab}>+</button>
        <div className="sp-lib-more-wrap" ref={moreRef}>
          <button className="sp-lib-more-btn" title="更多操作" onClick={() => setShowMore((v) => !v)}>⋯</button>
          {showMore && (
            <div className="sp-lib-more-menu">
              <button onClick={() => { onAddFiles(); setShowMore(false); }}>添加音乐</button>
              <button onClick={() => { onScanFolder(); setShowMore(false); }}>扫描文件夹</button>
              <button onClick={() => { onDedupe(); setShowMore(false); }}>删除重复歌曲</button>
              <button onClick={() => { setEditMode(true); setShowMore(false); }}>批量编辑标签</button>
            </div>
          )}
        </div>
      </div>

      {/* ── 可折叠队列面板已移除：队列统一从底部播放栏按钮查看 ── */}
      </>)}

      {/* ── 历史视图标题 ── */}
      {!selectedGroup && libraryView === "history" && (
        <div className="sp-pl-header" style={{ padding: "6px 0 10px" }}>
          <span className="sp-pl-name">最近播放</span>
          <span className="sp-pl-count">{recentTracks.length} 首</span>
          {recentTracks.length > 0 && (
            <button className="sp-outline-btn" style={{ marginLeft: "auto", fontSize: 11, padding: "3px 10px" }} onClick={() => onViewChange("all")}>返回全部</button>
          )}
        </div>
      )}

      {/* ── 视图选项卡 ── */}
      {!selectedGroup && libraryView !== "history" && (
      <div className="sp-view-tabs">
        {VIEW_TABS.map(([v, label]) => (
          <button key={v} className={"sp-view-tab" + (libraryView === v ? " active" : "")} onClick={() => { onViewChange(v); onBack(); }}>
            {label}
            <span className="sp-view-tab-badge">
              {v==="all"?tracks.length:v==="artists"?new Set(tracks.map(t=>t.artist||"未知")).size:v==="albums"?new Set(tracks.map(t=>t.album||"未知")).size:new Set(tracks.map(t=>t.relPath?.split(/[/\\]/).slice(0,-1).join('/')||'/')).size}
            </span>
          </button>
        ))}
      </div>
      )}

      {/* ── 最近播放列表 ── */}
      {libraryView === "history" && !selectedGroup && (
        recentTracks.length === 0 ? (
          <div className="sp-page-empty">
            <div className="sp-empty-icon">{IconNote}</div>
            <p style={{ color: "#fff", margin: "14px 0 6px", fontSize: 16, fontWeight: 700 }}>暂无播放历史</p>
            <span style={{ color: "#b3b3b3", fontSize: 13 }}>播放过的歌曲会出现在这里</span>
          </div>
        ) : (
          <div className="sp-table" style={{ padding: 0 }}>
            <div className="sp-table-head">
              <span className="sp-col-idx">#</span>
              <span className="sp-col-sortable">标题</span>
              <span className="sp-col-sortable">艺术家</span>
              <span className="sp-col-sortable">专辑</span>
              <span className="sp-col-sortable sp-col-dur">时长</span>
              <span className="sp-col-del" />
            </div>
            <div className="sp-tracklist" style={{ padding: "4px 0 20px" }}>
              {recentTracks.map((t, i) => trackRow(t, i))}
            </div>
          </div>
        )
      )}

      {/* ── 批量编辑选择栏 ── */}
      {editMode && !selectedGroup && libraryView !== "history" && (
        <div className="sp-batch-bar">
          <span>已选 {selectedIds.size} 首</span>
          <button onClick={openBatchEditor} disabled={selectedIds.size === 0}>编辑选中</button>
          <button onClick={() => setSelectedIds(new Set(sortedLibraryTracks.map((t) => t.id)))}>全选</button>
          <button onClick={() => { setEditMode(false); setSelectedIds(new Set()); }}>取消</button>
        </div>
      )}

      {/* ── 曲目列表（全部 / 播放列表） ── */}
      {libraryView === "all" && !selectedGroup && (
        tracks.length === 0 ? (
          <div className="sp-page-empty">
            <div className="sp-empty-icon">{IconNote}</div>
            <p style={{ color: "#fff", margin: "14px 0 6px", fontSize: 16, fontWeight: 700 }}>还没有歌曲</p>
            <span style={{ color: "#b3b3b3", fontSize: 13 }}>扫描文件夹或选择音乐文件导入</span>
            <div className="sp-empty-actions">
              <button className="sp-empty-btn" onClick={onScanFolder}>{IconFolder} 扫描文件夹</button>
              <button className="sp-empty-btn ghost" onClick={onAddFiles}>{IconPlus} 添加音乐</button>
            </div>
          </div>
        ) : (
          <div className="sp-table" style={{ padding: 0 }}>
            {activePlaylist && (
              <div className="sp-pl-header" style={{ padding: "6px 0 10px" }}>
                <span className="sp-pl-name">{activePlaylist.name}</span>
                <span className="sp-pl-count">{playlistTracks.length} 首</span>
                {playlistTracks.length === 0 && <span className="sp-pl-hint">从下方歌曲添加到列表</span>}
              </div>
            )}
            <div className="sp-table-head">
              <span className="sp-col-idx">#</span>
              <span className={"sp-col-sortable" + (libSort.key === "name" ? " sp-sort-ind active" : "")} onClick={() => onSort("name")}>标题
                {libSort.key === "name" && <span className={"sp-sort-ind active"}>{sortIndicator(true, libSort.asc)}</span>}
                {libSort.key !== "name" && <span className="sp-sort-ind">{sortIndicator(false, libSort.asc)}</span>}
              </span>
              <span className={"sp-col-sortable" + (libSort.key === "artist" ? " sp-sort-ind active" : "")} onClick={() => onSort("artist")}>艺术家
                {libSort.key === "artist" && <span className={"sp-sort-ind active"}>{sortIndicator(true, libSort.asc)}</span>}
                {libSort.key !== "artist" && <span className="sp-sort-ind">{sortIndicator(false, libSort.asc)}</span>}
              </span>
              <span className={"sp-col-sortable" + (libSort.key === "album" ? " sp-sort-ind active" : "")} onClick={() => onSort("album")}>专辑
                {libSort.key === "album" && <span className={"sp-sort-ind active"}>{sortIndicator(true, libSort.asc)}</span>}
                {libSort.key !== "album" && <span className="sp-sort-ind">{sortIndicator(false, libSort.asc)}</span>}
              </span>
              <span className={"sp-col-sortable sp-col-dur" + (libSort.key === "duration" ? " sp-sort-ind active" : "")} onClick={() => onSort("duration")}>时长
                {libSort.key === "duration" && <span className={"sp-sort-ind active"}>{sortIndicator(true, libSort.asc)}</span>}
                {libSort.key !== "duration" && <span className="sp-sort-ind">{sortIndicator(false, libSort.asc)}</span>}
              </span>
              {activePlaylist && <span className="sp-col-sort" />}
              <span className="sp-col-del" />
            </div>
            <div className="sp-tracklist" style={{ padding: "4px 0 20px" }}>
              {activePlaylist && playlistTracks.length === 0 && tracks.length > 0 && (
                <div className="sp-empty" style={{ minHeight: 100, padding: 20 }}>
                  <p style={{ fontSize: 14 }}>此列表暂无歌曲</p>
                  <span style={{ fontSize: 12 }}>点击 + 添加到当前列表</span>
                </div>
              )}
              {sortedLibraryTracks.map((t, i) => trackRow(t, i, { inPlaylist: !!activePlaylist, total: playlistTracks.length }))}
            </div>
          </div>
        )
      )}
      {libraryView !== "all" && libraryView !== "history" && !selectedGroup && <ArtistsAlbumsView view={libraryView} tracks={tracks} onSelect={onSelectGroup} />}
      {selectedGroup && libraryView === "artists" && (
        <ArtistDetail
          key={selectedGroup}
          artistName={selectedGroup}
          tracks={tracks.filter((t) => (t.artist || "未知艺术家") === selectedGroup)}
          currentId={currentId}
          onPlay={onPlay}
          removeTrack={onRemoveTrack}
          addToQueue={onAddToQueue}
          onShuffle={onToggleShuffle}
          onPlayNext={onPlayNext}
          onEditTags={onEditTags}
          onShowInfo={onShowInfo}
        />
      )}
      {selectedGroup && libraryView === "albums" && (
        <AlbumDetail
          key={selectedGroup}
          albumName={selectedGroup}
          tracks={tracks.filter((t) => (t.album || "未知专辑") === selectedGroup)}
          currentId={currentId}
          onPlay={onPlay}
          removeTrack={onRemoveTrack}
          addToQueue={onAddToQueue}
          onShuffle={onToggleShuffle}
          onPlayNext={onPlayNext}
          onEditTags={onEditTags}
          onShowInfo={onShowInfo}
        />
      )}
      {selectedGroup && libraryView === "folders" && (
        <GroupTrackList
          groupName={selectedGroup}
          tracks={tracks.filter((t) => (t.relPath ? t.relPath.split(/[/\\]/).slice(0, -1).join("/") || "/" : "/") === selectedGroup)}
          currentId={currentId}
          onPlay={onPlay}
          removeTrack={onRemoveTrack}
          onBack={onBack}
          onAddToQueue={onAddToQueue}
          onPlayNext={onPlayNext}
          onEditTags={onEditTags}
          onShowInfo={onShowInfo}
        />
      )}

      {/* 右键菜单 */}
      <TrackContextMenu menu={menu} onClose={() => setMenu(null)} />
    </section>
  );
}
