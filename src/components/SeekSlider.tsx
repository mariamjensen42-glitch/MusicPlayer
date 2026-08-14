import { useEffect, useRef, useState } from "react";

interface SeekSliderProps {
  value: number;
  max: number;
  disabled?: boolean;
  onSeek: (v: number) => void;
}

/**
 * 进度条滑块：拖动过程中仅更新本地显示（不触发 seek），
 * 松手/键盘确认/失焦时才提交一次 seek —— 避免拖动时 seek 命令风暴
 * 导致后端反复重新解码（FLAC 等格式）产生破音。
 */
export function SeekSlider({ value, max, disabled, onSeek }: SeekSliderProps) {
  const [dragPos, setDragPos] = useState<number | null>(null);
  const dragging = useRef(false);
  const prevValue = useRef(value);

  // 非拖动状态下外部 value 变化（如切歌、进度自然推进）时，
  // 清除未提交的拖动位置，避免残留的 dragPos 误提交到新曲目
  useEffect(() => {
    if (!dragging.current && prevValue.current !== value) {
      setDragPos(null);
    }
    prevValue.current = value;
  }, [value]);

  // 曲目变化（时长变化）时作废未提交的拖动位置：即使正在拖动中切歌，
  // 残留的 dragPos 也不能提交到新曲目
  useEffect(() => {
    setDragPos(null);
    dragging.current = false;
  }, [max]);

  const shown = dragPos ?? value;
  const pct = max > 0 ? Math.min(100, (shown / max) * 100) : 0;

  function commit() {
    dragging.current = false;
    if (dragPos !== null) {
      onSeek(dragPos);
      setDragPos(null);
    }
  }

  return (
    <input
      type="range"
      className="sp-slider"
      min={0}
      max={max || 0}
      step={0.1}
      value={Math.min(shown, max || 0)}
      disabled={disabled}
      style={{ background: `linear-gradient(90deg, #1DB954 ${pct}%, #4d4d4d ${pct}%)` }}
      onChange={(e) => { dragging.current = true; setDragPos(Number(e.target.value)); }}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  );
}
