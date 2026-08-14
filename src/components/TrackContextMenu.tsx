import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  Info,
  ListPlus,
  ListX,
  PenLine,
  Play,
  SkipForward,
  Trash2,
} from "lucide-react";
import type { Track } from "../types";
import "./TrackContextMenu.css";

export type TrackMenuItem =
  | { kind: "divider" }
  | {
      kind: "item";
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    };

export interface TrackMenuState {
  x: number;
  y: number;
  items: TrackMenuItem[];
}

/** 构建曲目右键菜单的标准项 */
export function buildTrackMenu(o: {
  track: Track;
  onPlay: () => void;
  onPlayNext: () => void;
  onAddToQueue: () => void;
  onShowInfo: () => void;
  onEditTags: () => void;
  /** 非播放列表行:删除 */
  onRemove?: () => void;
  /** 播放列表行:上下移与移出 */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemoveFromPlaylist?: () => void;
  moveUpDisabled?: boolean;
  moveDownDisabled?: boolean;
}): TrackMenuItem[] {
  const items: TrackMenuItem[] = [
    { label: "播放", kind: "item", icon: <Play size={14} />, onClick: o.onPlay },
    { label: "下一首播放", kind: "item", icon: <SkipForward size={14} />, onClick: o.onPlayNext },
    { label: "添加到队列", kind: "item", icon: <ListPlus size={14} />, onClick: o.onAddToQueue },
    { kind: "divider" },
    { label: "歌曲信息", kind: "item", icon: <Info size={14} />, onClick: o.onShowInfo },
    { label: "编辑标签", kind: "item", icon: <PenLine size={14} />, onClick: o.onEditTags },
  ];
  if (o.onMoveUp || o.onMoveDown || o.onRemoveFromPlaylist) {
    items.push({ kind: "divider" });
    if (o.onMoveUp) items.push({ label: "上移", kind: "item", icon: <ChevronUp size={14} />, disabled: o.moveUpDisabled, onClick: o.onMoveUp });
    if (o.onMoveDown) items.push({ label: "下移", kind: "item", icon: <ChevronDown size={14} />, disabled: o.moveDownDisabled, onClick: o.onMoveDown });
    if (o.onRemoveFromPlaylist) items.push({ label: "移出列表", kind: "item", icon: <ListX size={14} />, danger: true, onClick: o.onRemoveFromPlaylist });
  } else if (o.onRemove) {
    items.push({ kind: "divider" });
    items.push({ label: "删除", kind: "item", icon: <Trash2 size={14} />, danger: true, onClick: o.onRemove });
  }
  return items;
}

interface TrackContextMenuProps {
  menu: TrackMenuState | null;
  onClose: () => void;
}

/** 右键菜单:定位到鼠标位置,自动修正视口边缘,点击外部/Esc/滚动关闭 */
export function TrackContextMenu({ menu, onClose }: TrackContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    window.addEventListener("scroll", onClose, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [menu, onClose]);

  // 渲染后测量并修正位置,避免超出视口(useLayoutEffect 在绘制前执行,无闪烁)
  useLayoutEffect(() => {
    if (!menu) { setPos(null); return; }
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)),
    });
  }, [menu]);

  if (!menu) return null;

  return (
    <div ref={ref} className="tcm" style={{ left: pos?.x ?? menu.x, top: pos?.y ?? menu.y }}>
      {menu.items.map((item, i) =>
        item.kind === "divider" ? (
          <div key={`d${i}`} className="tcm-divider" />
        ) : (
          <button
            key={i}
            className={"tcm-item" + (item.danger ? " danger" : "")}
            disabled={item.disabled}
            onClick={() => { item.onClick(); onClose(); }}
          >
            {item.icon && <span className="tcm-icon">{item.icon}</span>}
            {item.label}
          </button>
        ),
      )}
    </div>
  );
}
