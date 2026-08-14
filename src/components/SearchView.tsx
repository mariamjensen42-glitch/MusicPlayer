import type { Track } from "../types";
import { formatTime, hashHue } from "../lib/utils";
import { IconSearch, IconNote, IconBars, IconPlaySm, IconTrash } from "./icons";

interface SearchViewProps {
  query: string;
  filtered: Track[];
  currentId: string | null;
  onQueryChange: (q: string) => void;
  onPlay: (id: string) => void;
  onAddToQueue: (key: string) => void;
  onPlayNext: (key: string) => void;
  onRemoveTrack: (id: string) => void;
}

export function SearchView(props: SearchViewProps) {
  const { query, filtered, currentId, onQueryChange, onPlay, onAddToQueue, onPlayNext, onRemoveTrack } = props;

  return (<>
    <div className="sp-search-page"><div className="sp-search-big">{IconSearch}<input autoFocus type="text" placeholder="搜索本地歌曲" value={query} onChange={(e) => onQueryChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onQueryChange(""); }} />{query && <button className="sp-search-clear" onClick={() => onQueryChange("")}>✕</button>}</div></div>
    {query && (
      <div className="sp-search-results">
        <div className="sp-table-head"><span className="sp-col-idx">#</span><span className="sp-col-title">标题</span><span className="sp-col-dur">时长</span><span className="sp-col-del" /></div>
        <div className="sp-tracklist">
          {filtered.length === 0 && <div className="sp-empty" style={{ minHeight: 160 }}><p>没有找到与「{query}」匹配的歌曲</p></div>}
          {filtered.map((t, i) => (<div key={t.id} className={"sp-track" + (t.id === currentId ? " active" : "")} onClick={() => onPlay(t.id)}>
            <span className="sp-col-idx">{t.id === currentId ? IconBars : <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>}</span>
            <span className="sp-col-title"><span className="sp-track-art" style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}>{t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}</span>
              <span className="sp-track-text"><span className="sp-track-name" title={t.relPath || t.name}>{t.name}</span>
                {(t.artist || t.album) && <span className="sp-track-sub" title={`${t.artist ?? "未知艺术家"}${t.album ? ` · ${t.album}` : ""}`}>{t.artist ?? "未知艺术家"}{t.album ? ` · ${t.album}` : ""}</span>}
              </span></span>
            <span className="sp-col-dur">{formatTime(t.duration)}</span>
            <span className="sp-col-del"><button className="sp-next-btn" title="下一首播放" onClick={(e) => { e.stopPropagation(); onPlayNext(t.key); }}>⏭</button><button className="sp-queue-add" title="添加到队列" onClick={(e) => { e.stopPropagation(); onAddToQueue(t.key); }}>+</button><button className="sp-del-btn" title="删除" onClick={(e) => { e.stopPropagation(); onRemoveTrack(t.id); }}>{IconTrash}</button></span>
          </div>))}
        </div>
      </div>
    )}
    {!query && <div className="sp-page-empty" style={{ justifyContent: "flex-start", paddingTop: 60 }}><p style={{ color: "#b3b3b3", fontSize: 14 }}>输入歌曲名称开始搜索</p></div>}
  </>);
}
