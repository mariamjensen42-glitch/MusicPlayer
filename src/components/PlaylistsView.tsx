import { useCallback, useEffect, useRef, useState } from "react";
import type { OnlineTrack, PlaylistDetail, PlaylistSummary, PlaylistTag } from "../types";
import { fetchHotPlaylists, fetchPlaylistDetail, fetchPlaylistTags, PLAYLIST_PLATFORMS } from "../lib/playlists";
import { formatTime, hashHue, onlineKey } from "../lib/utils";
import { QualityBadge } from "./QualityBadge";
import { IconNote, IconBars, IconPlaySm, IconPlayAll } from "./icons";

interface PlaylistsViewProps {
  currentId: string | null;
  onPlayOnline: (t: OnlineTrack) => void;
  /** 播放整个歌单：第一首直接播，其余依次入队 */
  onPlayOnlineAll: (list: OnlineTrack[]) => void;
  onAddOnlineToQueue: (t: OnlineTrack) => void;
  onToast: (msg: string) => void;
  /** 查询在线曲目已解析的音质（key 见 onlineKey；未解析返回 undefined） */
  qualityOf?: (key: string) => string | undefined;
}

/** 平台 id → 中文名（详情头展示用） */
function platformName(id: string): string {
  return PLAYLIST_PLATFORMS.find((p) => p.id === id)?.name ?? id;
}

/**
 * 歌单封面：加载完成前显示渐变占位（居中音符），图片加载完成后淡入，
 * 加载失败回退占位。避免封面突变与 broken-image 图标。
 */
function Cover(props: { img?: string | null; name: string; detail?: boolean }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const hue = hashHue(props.name);
  const background = props.img && !failed
    ? "#1f1f1f"
    : `linear-gradient(135deg, hsl(${hue} 70% 50%), hsl(${hue + 45} 70% 36%))`;
  return (
    <div
      className={props.detail ? "sp-pl-detail-cover" : "sp-card-cover"}
      style={{ background }}
    >
      {props.img && !failed ? (
        <img
          className="sp-cover-img sp-cover-fade"
          style={{ opacity: loaded ? 1 : 0 }}
          src={props.img}
          alt=""
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="sp-pl-cover-icon">{IconNote}</span>
      )}
    </div>
  );
}

/** 在线歌单浏览：平台 tab → 分类 chips → 歌单卡片网格 → 详情曲目列表 */
export function PlaylistsView(props: PlaylistsViewProps) {
  const { currentId, onPlayOnline, onPlayOnlineAll, onAddOnlineToQueue, onToast, qualityOf } = props;

  const [source, setSource] = useState(PLAYLIST_PLATFORMS[0]?.id ?? "kg");
  const [tags, setTags] = useState<PlaylistTag[]>([]);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 已加载的页数（“加载更多”用）
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<PlaylistSummary | null>(null);
  const [detail, setDetail] = useState<PlaylistDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  // 重试计数（失败后点「重试」重新触发加载）
  const [retryTick, setRetryTick] = useState(0);
  // 加载序号守卫（平台/分类切换时丢弃过期响应）
  const seqRef = useRef(0);

  // 平台或分类变化 → 重新加载歌单列表（并拉取该平台分类）
  useEffect(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    setPlaylists([]);
    setPage(1);
    void fetchHotPlaylists(source, 1, activeTag).then((list) => {
      if (seq !== seqRef.current) return;
      setPlaylists(list);
      setLoading(false);
    }).catch((e: unknown) => {
      if (seq !== seqRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    });
    // 分类只随平台加载一次（切换平台时清空选中分类）
    void fetchPlaylistTags(source).then((list) => {
      if (seq !== seqRef.current) return;
      setTags(list);
    }).catch(() => { /* 分类加载失败不阻塞歌单列表 */ });
  }, [source, activeTag, retryTick]);

  // 选中歌单 → 加载详情
  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    const seq = ++seqRef.current;
    setDetailLoading(true);
    setDetail(null);
    void fetchPlaylistDetail(selected.source, selected.id).then((d) => {
      if (seq !== seqRef.current) return;
      setDetail(d);
      setDetailLoading(false);
    }).catch((e: unknown) => {
      if (seq !== seqRef.current) return;
      setDetailLoading(false);
      onToast(e instanceof Error ? e.message : String(e));
      setSelected(null);
    });
  }, [selected, onToast]);

  const switchPlatform = useCallback((id: string) => {
    setActiveTag(null);
    setSource(id);
  }, []);

  const loadMore = useCallback(() => {
    if (loading) return;
    setLoading(true);
    const nextPage = page + 1;
    void fetchHotPlaylists(source, nextPage, activeTag).then((list) => {
      setPlaylists((prev) => [...prev, ...list]);
      setPage(nextPage);
      setLoading(false);
    }).catch((e: unknown) => {
      setLoading(false);
      onToast(e instanceof Error ? e.message : String(e));
    });
  }, [loading, page, source, activeTag, onToast]);

  /* ── 详情视图 ── */
  if (selected) {
    return (
      <div className="sp-pl-detail">
        <button className="sp-topbar-back" onClick={() => setSelected(null)} title="返回歌单列表">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
        </button>
        <div className="sp-pl-detail-head">
          <Cover img={detail?.info.img ?? null} name={detail?.info.name || selected.name} detail />
          <div className="sp-pl-detail-info">
            <span className="sp-hero-eyebrow">{platformName(selected.source)}歌单</span>
            <h1 className="sp-hero-title" title={detail?.info.name || selected.name}>{detail?.info.name || selected.name}</h1>
            <p className="sp-hero-meta">{detail?.info.author ? `${detail.info.author} · ` : ""}{detail ? `${detail.list.length} 首歌曲` : ""}</p>
            <div className="sp-hero-actions">
              <button className="sp-empty-btn" disabled={detailLoading || !detail} onClick={() => detail && onPlayOnlineAll(detail.list)}>
                {IconPlayAll} 播放全部
              </button>
            </div>
          </div>
        </div>
        {detailLoading && <div className="sp-empty" style={{ minHeight: 160 }}><p>正在加载歌单…</p></div>}
        {detail && (
          <div className="sp-search-results" style={{ padding: "14px 0 0" }}>
            <div className="sp-table-head"><span className="sp-col-idx">#</span><span className="sp-col-title">标题</span><span className="sp-col-dur">时长</span><span className="sp-col-del" /></div>
            <div className="sp-tracklist">
              {detail.list.map((t, i) => {
                const key = onlineKey(t);
                // 已解析的实际音质优先（播放过）；否则显示平台接口标注的可用最高档
                const q = qualityOf?.(key) ?? t.qualitys?.[0];
                return (
                  <div key={key} className={"sp-track" + (key === currentId ? " active" : "")} onClick={() => onPlayOnline(t)}>
                    <span className="sp-col-idx">{key === currentId ? IconBars : <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>}</span>
                    <span className="sp-col-title"><span className="sp-track-art" style={{ background: t.picUrl ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}>{t.picUrl ? <img className="sp-cover-img" src={t.picUrl} alt="" /> : IconNote}</span>
                      <span className="sp-track-text"><span className="sp-track-name" title={t.name}>{t.artist ? `${t.artist} - ${t.name}` : t.name}</span>
                        {(t.album || q) && (
                          <span className="sp-track-sub" title={t.album ?? ""}>
                            {t.album}
                            {q && <QualityBadge quality={q} />}
                          </span>
                        )}
                      </span></span>
                    <span className="sp-col-dur">{t.duration > 0 ? formatTime(t.duration) : "—:—"}</span>
                    <span className="sp-col-del"><button className="sp-queue-add" title="添加到队列" onClick={(e) => { e.stopPropagation(); onAddOnlineToQueue(t); }}>+</button></span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  /* ── 歌单列表视图 ── */
  return (<>
    <div className="sp-pl-top">
      <div className="sp-view-tabs">
        {PLAYLIST_PLATFORMS.map((p) => (
          <button key={p.id} className={"sp-view-tab" + (source === p.id ? " active" : "")} onClick={() => switchPlatform(p.id)}>{p.name}</button>
        ))}
      </div>
      {tags.length > 0 && (
        <div className="sp-pl-chips">
          <button className={"sp-pl-chip" + (activeTag === null ? " active" : "")} onClick={() => setActiveTag(null)}>全部</button>
          {tags.map((tag) => (
            <button key={tag.id} className={"sp-pl-chip" + (activeTag === tag.id ? " active" : "")} onClick={() => setActiveTag(tag.id)}>{tag.name}</button>
          ))}
        </div>
      )}
    </div>

    {error && (
      <div className="sp-page-empty">
        <p style={{ color: "#b3b3b3", fontSize: 14 }}>{error}</p>
        <button className="sp-empty-btn" style={{ marginTop: 14 }} onClick={() => setRetryTick((t) => t + 1)}>重试</button>
      </div>
    )}
    {!error && loading && playlists.length === 0 && <div className="sp-page-empty"><p style={{ color: "#b3b3b3", fontSize: 14 }}>正在加载歌单…</p></div>}
    {!error && !loading && playlists.length === 0 && (
      <div className="sp-page-empty"><p style={{ color: "#b3b3b3", fontSize: 14 }}>暂无歌单</p></div>
    )}
    {playlists.length > 0 && (
      <div className="sp-grid" style={{ paddingTop: 18 }}>
        {playlists.map((pl) => (
          <div key={pl.id} className="sp-card" onClick={() => setSelected(pl)}>
            <Cover img={pl.img} name={pl.name} />
            <div className="sp-card-name" title={pl.name}>{pl.name}</div>
            <div className="sp-card-meta">{[pl.playCount, pl.author].filter(Boolean).join(" · ")}</div>
          </div>
        ))}
      </div>
    )}
    {playlists.length > 0 && (
      <div className="sp-pl-more">
        <button className="sp-empty-btn" disabled={loading} onClick={loadMore}>{loading ? "加载中..." : "加载更多"}</button>
      </div>
    )}
  </>);
}
