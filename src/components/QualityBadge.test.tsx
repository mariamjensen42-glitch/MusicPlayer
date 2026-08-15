// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { QualityBadge, qualityLabel } from "./QualityBadge";

describe("qualityLabel", () => {
  it("lx-music 标准档位映射为展示标签", () => {
    expect(qualityLabel("128k")).toBe("128K");
    expect(qualityLabel("320k")).toBe("320K");
    expect(qualityLabel("flac")).toBe("FLAC");
    expect(qualityLabel("flac24bit")).toBe("FLAC 24bit");
  });

  it("未知档位原样大写展示（hq / sq 等扩展档位）", () => {
    expect(qualityLabel("hq")).toBe("HQ");
    expect(qualityLabel("sq")).toBe("SQ");
    expect(qualityLabel("hires")).toBe("HIRES");
  });
});

describe("QualityBadge", () => {
  it("渲染音质徽标与悬浮说明", () => {
    render(<QualityBadge quality="flac" />);
    const badge = screen.getByText("FLAC");
    expect(badge).toBeTruthy();
    expect(badge.className).toBe("sp-quality-badge");
    expect(badge.getAttribute("title")).toBe("音质 FLAC");
  });
});
