import { BoxRenderable, TextRenderable } from "@opentui/core";
import type { RenderContext } from "@opentui/core";
import type { Config } from "./config.js";
import { formatElapsed } from "./session-summary.js";
import type { SessionSummary } from "./session-summary.js";
import { formatClock } from "./timestamps.js";
import type { ZoneOptions } from "./timestamps.js";

const TITLE = "Session Timestamp";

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
  const detail = (label: string, value: string): string => `• ${label.padEnd(10)}${value}`;
  return [
    header,
    detail("Started", formatClock(summary.startedAt, config.hourFormat, false, zone)),
    detail("Last", `${formatClock(summary.lastActivityAt, config.hourFormat, false, zone)} (${age} ago)`),
    detail("Duration", formatElapsed(summary.elapsedMs)),
  ];
}

export type PanelText = { content: string };

export type PanelBox = { readonly isDestroyed?: boolean; add?(child: unknown): void; remove?(child: unknown): void };

export type SessionPanel = { readonly nodes: unknown[]; update(rows: readonly string[]): void };

export type SessionPanelOptions = {
  onToggle: () => void;
  createBox?: (renderer: RenderContext, onMouseDown: () => void) => PanelBox;
  createText?: (renderer: RenderContext) => PanelText;
};

const defaultCreateBox = (renderer: RenderContext, onMouseDown: () => void): PanelBox =>
  new BoxRenderable(renderer, { flexDirection: "column", gap: 0, onMouseDown }) as unknown as PanelBox;

const defaultCreateText = (renderer: RenderContext): PanelText =>
  new TextRenderable(renderer, { content: "" }) as unknown as PanelText;

function setContent(node: PanelText, content: string): void {
  if (node.content !== content) {
    node.content = content;
  }
}

export function createSessionPanel(renderer: RenderContext, options: SessionPanelOptions): SessionPanel {
  const onMouseDown = (): void => options.onToggle();
  let box: PanelBox | null = null;
  let header: PanelText | null = null;
  let details: PanelText | null = null;
  let attached = false;
  try {
    box = (options.createBox ?? defaultCreateBox)(renderer, onMouseDown);
    header = (options.createText ?? defaultCreateText)(renderer);
    details = (options.createText ?? defaultCreateText)(renderer);
    box.add?.(header);
    box.add?.(details);
    attached = true;
  } catch {
    // a broken renderer must not break registration
  }
  return {
    nodes: box === null ? [] : [box as unknown],
    update(rows: readonly string[]): void {
      if (box === null || box.isDestroyed || header === null || details === null) {
        return;
      }
      try {
        setContent(header, rows[0] ?? "");
        const detail = rows.slice(1).join("\n");
        setContent(details, detail);
        if (detail === "" && attached) {
          box.remove?.(details);
          attached = false;
        } else if (detail !== "" && !attached) {
          box.add?.(details);
          attached = true;
        }
      } catch {
        // a hostile node must not break the frame
      }
    },
  };
}
