import { BoxRenderable, TextAttributes, TextRenderable } from "@opentui/core";
import type { RGBA, RenderContext } from "@opentui/core";
import type { Config } from "./config.js";
import { formatElapsed } from "./session-summary.js";
import type { SessionSummary } from "./session-summary.js";
import { formatClock } from "./timestamps.js";
import type { ZoneOptions } from "./timestamps.js";

const TITLE = "Session Timestamp";
const LABELS = ["Started", "Last", "Duration"];

export function sessionPanelRows(
  summary: SessionSummary | null,
  config: Config,
  now: number,
  zone: ZoneOptions = {},
): string[] {
  if (summary === null || !config.showSessionPanel) {
    return [];
  }
  const header = config.panelCollapsed ? `▸ ${TITLE}` : `▾ ${TITLE}`;
  if (config.panelCollapsed) {
    return [header];
  }
  const age = formatElapsed(Math.max(0, now - summary.lastActivityAt));
  return [
    header,
    formatClock(summary.startedAt, config.hourFormat, false, zone),
    `${formatClock(summary.lastActivityAt, config.hourFormat, false, zone)} (${age} ago)`,
    formatElapsed(summary.elapsedMs),
  ];
}

export type SessionPanel = { readonly nodes: unknown[]; update(rows: readonly string[]): void };

export type SessionPanelOptions = {
  onToggle: () => void;
  textColors: { readonly base: string | RGBA; readonly muted: string | RGBA };
};

type PanelView = {
  box: BoxRenderable;
  header: TextRenderable;
  details: BoxRenderable;
  metrics: Array<{ label: TextRenderable; value: TextRenderable }>;
};

function setContent(node: TextRenderable, content: string): void {
  if (String(node.content) !== content) {
    node.content = content;
  }
}

export function createSessionPanel(renderer: RenderContext, options: SessionPanelOptions): SessionPanel {
  let view: PanelView | null = null;
  try {
    const box = new BoxRenderable(renderer, { flexDirection: "column", gap: 0, visible: false });
    const header = new TextRenderable(renderer, {
      content: "",
      attributes: TextAttributes.BOLD,
      selectable: false,
      onMouseUp: (event) => {
        if (event.button === 0) {
          options.onToggle();
        }
      },
    });
    const details = new BoxRenderable(renderer, { flexDirection: "column", gap: 0 });
    box.add(header);
    box.add(details);
    const metrics = LABELS.map((name) => {
      const row = new BoxRenderable(renderer, { flexDirection: "row", justifyContent: "space-between", gap: 1 });
      const label = new TextRenderable(renderer, { content: name, wrapMode: "none", flexShrink: 0 });
      const value = new TextRenderable(renderer, { content: "", wrapMode: "none", textAlign: "right", truncate: true });
      row.add(label);
      row.add(value);
      details.add(row);
      return { label, value };
    });
    view = { box, header, details, metrics };
  } catch {
    // a broken renderer must not break registration
  }
  return {
    nodes: view === null ? [] : [view.box],
    update(rows: readonly string[]): void {
      if (view === null || view.box.isDestroyed) {
        return;
      }
      const { box, header, details, metrics } = view;
      try {
        box.visible = rows.length > 0;
        details.visible = rows.length > 1;
        const { base, muted } = options.textColors;
        header.fg = base;
        setContent(header, rows[0] ?? "");
        for (const [index, { label, value }] of metrics.entries()) {
          label.fg = muted;
          value.fg = base;
          setContent(value, rows[index + 1] ?? "");
        }
      } catch {
        // a hostile node must not break the frame
      }
    },
  };
}
