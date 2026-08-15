import { useEffect, useRef, useState } from "react";
import type { OnlineTrack, Track } from "../types";
import { formatTime, hashHue, isTauri, onlineKey } from "../lib/utils";
import { QualityBadge } from "./QualityBadge";
import { IconSearch, IconNote, IconBars, IconPlaySm, IconTrash } from "./icons";

interface SearchViewProps {
  query: string;
  filtered: Track[];
  currentId: string | null;
  /** 在线搜索结果（由父组件持有，跨页面存活） */
  onlineResults: OnlineTrack[];
  onlineSearching: boolean;
  /** 查询在线曲目已解析的音质（key 见 onlineKey；未解析返回 undefined） */
  qualityOf?: (key: string) => string | undefined;
  onQueryChange: (q: string) => void;
  /** 发起在线搜索，返回结果（父组件负责错误提示） */
  onSearchOnline: (q: string) => Promise<OnlineTrack[]>;
  /** 回填在线搜索结果（父组件持有 onlineResults 状态） */
  onOnlineResultsChange: (res: OnlineTrack[]) => void;
  onPlay: (id: string) => void;
  onPlayOnline: (t: OnlineTrack) => void;
  onAddToQueue: (key: string) => void;
  onAddToQueueOnline: (t: OnlineTrack) => void;
  onPlayNext: (key: string) => void;
  onPlayNextOnline: (t: OnlineTrack) => void;
  onRemoveTrack: (id: string) => void;
}

/** 在线搜索防抖毫秒数 */
const ONLINE_DEBOUNCE_MS = 400;

/** 平台标识 → 中文名（结果行徽章） */
const PLATFORM_NAMES: Record<string, string> = {
  wy: "网易云",
  kg: "酷狗",
  kw: "酷我",
  tx: "QQ音乐",
  mg: "咪咕",
};

export function SearchView(props: SearchViewProps) {
  const {
    query, filtered, currentId, onlineResults, onlineSearching, qualityOf,
    onQueryChange, onSearchOnline, onOnlineResultsChange,
    onPlay, onPlayOnline, onAddToQueue, onAddToQueueOnline,
    onPlayNext, onPlayNextOnline, onRemoveTrack,
  } = props;

  const [tab, setTab] = useState<"local" | "online">("local");
  const [onlineQuery, setOnlineQuery] = useState("");
  // 序号守卫：丢弃过期响应（快速连续输入时只采纳最后一次）
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = ++seqRef.current;
    if (tab !== "online") { return; }
    const q = onlineQuery.trim();
    if (!q || !isTauri()) { return; }
    const timer = window.setTimeout(() => {
      void onSearchOnline(q).then((res) => {
        if (seq !== seqRef.current) return;
        onOnlineResultsChange(res);
      });
    }, ONLINE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, onlineQuery, onSearchOnline]);

  const inputValue = tab === "local" ? query : onlineQuery;
  const onInput = (v: string) => {
    if (tab === "local") onQueryChange(v);
    else setOnlineQuery(v);
  };

  return (<>
    <div className="sp-search-page">
      <div className="sp-view-tabs">
        <button className={"sp-view-tab" + (tab === "local" ? " active" : "")} onClick={() => setTab("local")}>本地</button>
        <button className={"sp-view-tab" + (tab === "online" ? " active" : "")} onClick={() => setTab("online")}>在线</button>
      </div>
      <div className="sp-search-big">{IconSearch}<input autoFocus type="text" placeholder={tab === "online" ? "搜索网易云在线歌曲" : "搜索本地歌曲"} value={inputValue} onChange={(e) => onInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onInput(""); }} />{inputValue && <button className="sp-search-clear" onClick={() => onInput("")}>✕</button>}</div>
    </div>

    {tab === "online" ? (
      onlineResults.length === 0 && !onlineSearching ? (
        <div className="sp-page-empty" style={{ justifyContent: "flex-start", paddingTop: 60 }}>
          <p style={{ color: "#b3b3b3", fontSize: 14 }}>
            {!isTauri() ? "在线搜索需要桌面应用" : "输入歌曲名称搜索在线歌曲"}
          </p>
        </div>
      ) : (
        <div className="sp-search-results">
          <div className="sp-table-head"><span className="sp-col-idx">#</span><span className="sp-col-title">标题</span><span className="sp-col-dur">时长</span><span className="sp-col-del" /></div>
          <div className="sp-tracklist">
            {onlineSearching && onlineResults.length === 0 && <div className="sp-empty" style={{ minHeight: 160 }}><p>正在搜索…</p></div>}
            {onlineResults.map((s, i) => {
              const key = onlineKey(s);
              // 已解析的实际音质优先（播放过）；否则显示平台接口标注的可用最高档
              const q = qualityOf?.(key) ?? s.qualitys?.[0];
              return (
                <div key={key} className={"sp-track" + (key === currentId ? " active" : "")} onClick={() => onPlayOnline(s)}>
                  <span className="sp-col-idx">{key === currentId ? IconBars : <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>}</span>
                  <span className="sp-col-title"><span className="sp-track-art" style={{ background: s.picUrl ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(s.name)} 70% 50%), hsl(${hashHue(s.name) + 45} 70% 36%))` }}>{s.picUrl ? <img className="sp-cover-img" src={s.picUrl} alt="" /> : IconNote}</span>
                    <span className="sp-track-text"><span className="sp-track-name" title={s.name}>{s.artist ? `${s.artist} - ${s.name}` : s.name}</span>
                      <span className="sp-track-sub" title={s.album}>{s.artist || "未知艺术家"}{s.album ? ` · ${s.album}` : ""}<span className="sp-online-badge">{PLATFORM_NAMES[s.source] ?? s.source}</span>{q && <QualityBadge quality={q} />}</span>
                    </span></span>
                  <span className="sp-col-dur">{s.duration > 0 ? formatTime(s.duration) : "—:—"}</span>
                  <span className="sp-col-del"><button className="sp-next-btn" title="下一首播放" onClick={(e) => { e.stopPropagation(); onPlayNextOnline(s); }}>⏭</button><button className="sp-queue-add" title="添加到队列" onClick={(e) => { e.stopPropagation(); onAddToQueueOnline(s); }}>+</button></span>
                </div>
              );
            })}
          </div>
        </div>
      )
    ) : (
      <>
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
      </>
    )}
  </>);
}
