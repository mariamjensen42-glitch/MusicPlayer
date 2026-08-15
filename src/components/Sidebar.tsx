import type { Playlist } from "../types";
import {
  IconLogo, IconHome, IconSearch, IconLibrary, IconNote, IconPlus, IconList,
} from "./icons";

export type NavPage = "home" | "search" | "playlists" | "library" | "player" | "settings";

interface SidebarProps {
  activePage: NavPage;
  playlists: Playlist[];
  activePlaylistId: string | null;
  renamingId: string | null;
  newName: string;
  trackCount: number;
  onNavigate: (page: NavPage) => void;
  onSelectPlaylist: (id: string | null) => void;
  onCreatePlaylist: (name: string) => void;
  onRenamePlaylist: (id: string, name: string) => void;
  onDeletePlaylist: (id: string) => void;
  onToFront: (id: string) => void;
  onStartRename: (id: string, name: string) => void;
  onNewNameChange: (name: string) => void;
  onCancelRename: () => void;
  onOpenRecent: () => void;
  /** 是否处于「最近播放」视图（用于导航高亮） */
  recentActive: boolean;
}

const NAV_ITEMS: { page: NavPage; label: string; icon: React.ReactNode; title: string }[] = [
  { page: "home", label: "首页", icon: IconHome, title: "首页" },
  { page: "search", label: "搜索", icon: IconSearch, title: "搜索歌曲" },
  { page: "playlists", label: "歌单", icon: IconList, title: "在线歌单" },
  { page: "library", label: "你的音乐", icon: IconLibrary, title: "你的音乐" },
];

export function Sidebar(props: SidebarProps) {
  const {
    activePage, playlists, activePlaylistId, renamingId, newName, trackCount,
    onNavigate, onSelectPlaylist, onCreatePlaylist, onRenamePlaylist,
    onDeletePlaylist, onToFront, onStartRename, onNewNameChange, onCancelRename,
    onOpenRecent, recentActive,
  } = props;

  return (
    <aside className="sp-sidebar">
      <div className="sp-logo">{IconLogo}<span className="sp-logo-text">Local Music</span></div>
      <nav className="sp-nav">
        {NAV_ITEMS.map(({ page, label, icon, title }) => (
          // 「你的音乐」与「最近播放」为互斥导航：最近播放视图下不高亮
          <button key={page} className={"sp-nav-item" + (activePage === page && !(page === "library" && recentActive) ? " active" : "")} onClick={() => onNavigate(page)} title={title}>{icon} {label}</button>
        ))}
        <button className={"sp-nav-item" + (recentActive ? " active" : "")} onClick={onOpenRecent} title="最近播放">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          最近播放
        </button>
        <button className={"sp-nav-item" + (activePage === "settings" ? " active" : "")} onClick={() => onNavigate("settings")} title="设置">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          设置
        </button>
      </nav>
      <div className="sp-lib">
        <div className="sp-lib-head"><span>播放列表</span>
          <button className="sp-lib-add" title="新建播放列表" onClick={() => { const name = window.prompt("播放列表名称：")?.trim(); if (name) onCreatePlaylist(name); }}>{IconPlus}</button>
        </div>
        <button className={"sp-lib-item" + (!activePlaylistId ? " active" : "")} onClick={() => onSelectPlaylist(null)}>
          <span className="sp-lib-icon">{IconNote}</span><span className="sp-lib-label">本地歌曲</span><span className="sp-lib-count">{trackCount}</span>
        </button>
        {playlists.map((pl) => (
          <div key={pl.id} className="sp-lib-item-wrap" onDoubleClick={() => onStartRename(pl.id, pl.name)}>
            {renamingId === pl.id ? (
              <input className="sp-lib-rename-input" autoFocus value={newName} onChange={(e) => onNewNameChange(e.target.value)} onBlur={() => onRenamePlaylist(pl.id, newName)} onKeyDown={(e) => { if (e.key === "Enter") onRenamePlaylist(pl.id, newName); if (e.key === "Escape") onCancelRename(); }} />
            ) : (
              // 外层使用 div[role=button]：避免 button 嵌套 button 的无效 HTML
              <div className={"sp-lib-item" + (pl.id === activePlaylistId ? " active" : "")} role="button" tabIndex={0}
                onClick={() => { onSelectPlaylist(pl.id); onToFront(pl.id); }}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectPlaylist(pl.id); onToFront(pl.id); } }}>
                <span className="sp-lib-icon">{IconNote}</span><span className="sp-lib-label">{pl.name}</span><span className="sp-lib-count">{pl.trackKeys.length}</span>
                <button className="sp-lib-item-rename" title="重命名" onClick={(e) => { e.stopPropagation(); onStartRename(pl.id, pl.name); }}>✎</button>
                <button className="sp-lib-item-del" title="删除播放列表" onClick={(e) => { e.stopPropagation(); if (window.confirm(`确定删除「${pl.name}」？`)) onDeletePlaylist(pl.id); }}>✕</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
