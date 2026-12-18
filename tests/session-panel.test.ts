import { describe, expect, mock, test } from "bun:test";
import type { RenderContext } from "@opentui/core";

type BoxOptions = { flexDirection: string; gap: number; justifyContent?: string };
type TextOptions = {
  content?: string;
  attributes?: number;
  textAlign?: string;
  onMouseUp?: (event: { button: number }) => void;
};

class FakeBox {
  children: unknown[] = [];
  visible = true;
  isDestroyed = false;
  constructor(renderer: unknown, readonly options: BoxOptions) {
    if (renderer === "broken") {
      throw new Error("broken renderer");
    }
  }
  add(child: unknown): void {
    this.children.push(child);
  }
}

class FakeText {
  content: string;
  fg?: string;
  constructor(_renderer: unknown, readonly options: TextOptions) {
    this.content = options.content ?? "";
  }
}

mock.module("@opentui/core", () => ({
  BoxRenderable: FakeBox,
  TextAttributes: { BOLD: 1 },
  TextRenderable: FakeText,
}));

import { DEFAULT_CONFIG } from "../src/config.js";
import { createSessionPanel, sessionPanelRows } from "../src/session-panel.js";
import { formatClock } from "../src/timestamps.js";

const localTime = (ms: number): string => formatClock(ms, "locale", false);

describe("sessionPanelRows", () => {
  const summary = { startedAt: 1_700_000_000_000, lastActivityAt: 1_700_000_000_000 + 44 * 60_000, elapsedMs: 44 * 60_000 };
  const now = 1_700_000_000_000 + 46 * 60_000;

  test("renders nothing without a summary", () => {
    expect(sessionPanelRows(null, DEFAULT_CONFIG, now)).toEqual([]);
  });

  test("renders nothing when the panel is disabled", () => {
    expect(sessionPanelRows(summary, { ...DEFAULT_CONFIG, showSessionPanel: false }, now)).toEqual([]);
  });

  test("returns an expanded header and unpadded detail values", () => {
    const rows = sessionPanelRows(summary, DEFAULT_CONFIG, now);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe("▾ Session Timestamp");
    expect(rows[1]).toBe(localTime(summary.startedAt));
    expect(rows[2]).toBe(`${localTime(summary.lastActivityAt)} (2m ago)`);
    expect(rows[3]).toBe("44m");
  });

  test("renders only the collapsed header while collapsed", () => {
    const rows = sessionPanelRows(summary, { ...DEFAULT_CONFIG, panelCollapsed: true }, now);
    expect(rows).toEqual(["▸ Session Timestamp"]);
  });

  test("never shows a negative age when now is before the last activity", () => {
    const rows = sessionPanelRows(summary, DEFAULT_CONFIG, summary.lastActivityAt - 60_000);
    expect(rows[2]).toContain("(<1m ago)");
  });

  test("the 12-hour clock renders the panel times", () => {
    const started = Date.UTC(2026, 5, 15, 6, 30);
    const twelveHour = { startedAt: started, lastActivityAt: started, elapsedMs: 60_000 };
    const rows = sessionPanelRows(
      twelveHour,
      { ...DEFAULT_CONFIG, hourFormat: "12" },
      started + 60_000,
      { locale: "en-US", timeZone: "Europe/Bucharest" },
    );
    expect(rows[1]).toBe("9:30 AM");
    expect(rows[2]).toBe("9:30 AM (1m ago)");
  });
});

const textColors = { base: "#ffffff", muted: "#808080" };
const expandedRows = ["▾ Session Timestamp", "10:00", "10:01 (1m ago)", "44m"];

function panelWith(onToggle: () => void = () => {}) {
  const panel = createSessionPanel({} as RenderContext, { onToggle, textColors });
  const box = panel.nodes[0] as FakeBox;
  const [header, details] = box.children as [FakeText, FakeBox];
  return { panel, box, header, details };
}

describe("createSessionPanel", () => {
  test("renders separate muted labels and right-aligned values", () => {
    const { panel, header, details } = panelWith();
    panel.update(expandedRows);
    expect(header.content).toBe("▾ Session Timestamp");
    expect(header.options.attributes).toBe(1);
    expect(header.fg).toBe(textColors.base);
    const rows = details.children as FakeBox[];
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.options.justifyContent)).toEqual(["space-between", "space-between", "space-between"]);
    const columns = rows.map((row) => row.children as [FakeText, FakeText]);
    expect(columns.map(([label]) => label.content)).toEqual(["Started", "Last", "Duration"]);
    expect(columns.map(([, value]) => value.content)).toEqual(expandedRows.slice(1));
    for (const [label, value] of columns) {
      expect(label.fg).toBe(textColors.muted);
      expect(value.fg).toBe(textColors.base);
      expect(value.options.textAlign).toBe("right");
    }
  });

  test("hides details when collapsed and hides the panel without a summary", () => {
    const { panel, box, header, details } = panelWith();
    panel.update(expandedRows);
    expect(details.visible).toBe(true);
    panel.update(["▸ Session Timestamp"]);
    expect(header.content).toBe("▸ Session Timestamp");
    expect(details.visible).toBe(false);
    expect(box.visible).toBe(true);
    panel.update([]);
    expect(box.visible).toBe(false);
    panel.update(expandedRows);
    expect(box.visible).toBe(true);
    expect(details.visible).toBe(true);
  });

  test("only the primary mouse button on the header calls onToggle", () => {
    let toggles = 0;
    const { header } = panelWith(() => {
      toggles += 1;
    });
    header.options.onMouseUp?.({ button: 2 });
    header.options.onMouseUp?.({ button: 0 });
    expect(toggles).toBe(1);
  });

  test("a throwing content setter cannot escape update", () => {
    const { panel, header } = panelWith();
    Object.defineProperty(header, "content", {
      get: () => "",
      set: () => {
        throw new Error("boom");
      },
    });
    expect(() => panel.update(expandedRows)).not.toThrow();
  });

  test("a broken renderer during creation does not throw and yields no nodes", () => {
    const renderer = "broken" as unknown as RenderContext;
    expect(() => createSessionPanel(renderer, { onToggle: () => {}, textColors })).not.toThrow();
    const panel = createSessionPanel(renderer, { onToggle: () => {}, textColors });
    expect(panel.nodes).toEqual([]);
    expect(() => panel.update(expandedRows)).not.toThrow();
  });

  test("update on a destroyed panel is skipped", () => {
    const { panel, box, header, details } = panelWith();
    panel.update(expandedRows);
    header.content = "kept";
    box.isDestroyed = true;
    panel.update(["▸ Session Timestamp"]);
    expect(header.content).toBe("kept");
    expect(details.visible).toBe(true);
  });
});
