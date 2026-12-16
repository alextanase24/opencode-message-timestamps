import type { Plugin } from "@opencode/plugin/tui";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { createAdapter } from "./adapter.js";
import { notifyApiListeners, publishApi } from "./api.js";
import type { Adapter, RenderNode, TimelineMessage } from "./adapter.js";
import { validateConfig } from "./config.js";
import type { Config } from "./config.js";
import { createSessionPanel, sessionPanelRows } from "./session-panel.js";
import { loadSettingsFile, resolveSettingsPath, saveSettingsFile } from "./settings-file.js";
import { openSettingsDialog, toggleSetting } from "./settings-dialog.js";

export { openSettingsDialog } from "./settings-dialog.js";
import { summarizeSession } from "./session-summary.js";
import type { SessionSummary } from "./session-summary.js";

type Context = Plugin.Context;
type SlotClaim = Parameters<Context["ui"]["slot"]>[0];
type SlotElement = ReturnType<SlotClaim["render"]>;

const FRAME_CALLBACK_KEY = Symbol.for("message-timestamps.frame-callback");

function frameCallbackRegistry(): WeakSet<object> {
  try {
    const descriptor: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(globalThis, FRAME_CALLBACK_KEY);
    const candidate: unknown = descriptor?.value;
    if (candidate instanceof WeakSet) {
      return candidate as WeakSet<object>;
    }
  } catch {
    // fall through to a fresh registry
  }
  const registry: WeakSet<object> = new WeakSet<object>();
  try {
    Object.defineProperty(globalThis, FRAME_CALLBACK_KEY, {
      value: registry,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // a hostile slot must not block registration
  }
  return registry;
}

function claimFrameCallback(registry: WeakSet<object>, renderer: object): boolean {
  if (registry.has(renderer)) {
    return false;
  }
  try {
    registry.add(renderer);
  } catch {
    // a hostile registry must not block first registration
  }
  return true;
}

function releaseFrameCallback(registry: WeakSet<object>, renderer: object): void {
  try {
    registry.delete(renderer);
  } catch {
    // a hostile registry must not break cleanup
  }
}

function sessionIDFromRoute(route: unknown): string | null {
  if (typeof route !== "object" || route === null) {
    return null;
  }
  const candidate = (route as Record<string, unknown>).sessionID;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}

function timelineTime(value: unknown): { created?: number; completed?: number } {
  const time: { created?: number; completed?: number } = {};
  if (typeof value !== "object" || value === null) {
    return time;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.created === "number") {
    time.created = record.created;
  }
  if (typeof record.completed === "number") {
    time.completed = record.completed;
  }
  return time;
}

function assistantTextRowID(messageID: string, content: unknown): string | undefined {
  if (!Array.isArray(content)) {
    return undefined;
  }
  const ordinals = { text: 0, reasoning: 0 };
  let firstRenderable: string | undefined;
  let firstText: string | undefined;
  for (const value of content) {
    if (typeof value !== "object" || value === null) {
      continue;
    }
    const part = value as Record<string, unknown>;
    if (part.type === "tool") {
      if (typeof part.id === "string") {
        firstRenderable ??= part.id;
      }
      continue;
    }
    if (part.type !== "text" && part.type !== "reasoning") {
      continue;
    }
    const ordinal = ordinals[part.type];
    ordinals[part.type] += 1;
    if (typeof part.text !== "string" || part.text.trim() === "") {
      continue;
    }
    const partID = `${part.type}:${ordinal}`;
    firstRenderable ??= partID;
    if (part.type === "text") {
      firstText = partID;
      break;
    }
  }
  if (firstText === undefined) {
    return undefined;
  }
  return firstText === firstRenderable ? messageID : `session-part:${messageID}:${firstText}`;
}

// Host message entries expose either "role" or "type"; keep only user/assistant turns.
export function toTimeline(messages: readonly unknown[], assistantStart = false): TimelineMessage[] {
  const result: TimelineMessage[] = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) {
      continue;
    }
    const record = message as Record<string, unknown>;
    const id = record.id;
    const role = record.role ?? record.type;
    if (typeof id !== "string" || (role !== "user" && role !== "assistant")) {
      continue;
    }
    result.push({
      id,
      role,
      time: timelineTime(record.time),
      textRowID: assistantStart && role === "assistant" ? assistantTextRowID(id, record.content) : undefined,
    });
  }
  return result;
}

const plugin = {
  id: "message-timestamps.tui",
  setup(context: Context) {
    const registry = frameCallbackRegistry();
    const rendererValue: unknown = context.renderer;
    const rendererKey: object | null =
      typeof rendererValue === "object" && rendererValue !== null ? rendererValue : null;
    const claimed = rendererKey !== null ? claimFrameCallback(registry, rendererKey) : false;
    let notified = false;
    const notify = (): void => {
      if (notified) {
        return;
      }
      notified = true;
      try {
        context.ui.toast.show({
          message: "Message timestamps failed; timestamps are disabled for this session.",
          variant: "warning",
        });
      } catch {
        // toasts are best-effort
      }
    };

    const rootNode = (): RenderNode => context.renderer.root as unknown as RenderNode;
    const detach = (callback: () => Promise<void>): void => {
      try {
        context.renderer.removeFrameCallback(callback);
      } catch {
        // renderer may already be torn down
      }
    };

    let adapter: Adapter | null = null;
    let onFrame: (() => Promise<void>) | null = null;
    let lastSummary: SessionSummary | null = null;
    let panel: ReturnType<typeof createSessionPanel> | null = null;
    let releaseSlot: (() => void) | null = null;
    let unpublishApi: (() => void) | null = null;
    const now = (): number => Date.now();

    try {
      const settingsPath =
        (context as Context & { settingsPath?: string }).settingsPath ??
        resolveSettingsPath(process.env, process.platform, homedir());
      let config: Config = existsSync(settingsPath)
        ? loadSettingsFile(settingsPath)
        : validateConfig((context.options ?? undefined) as unknown);
      const getConfig = (): Config => config;
      const persist = (next: Config): string | null => saveSettingsFile(settingsPath, next);
      const applyConfig = (next: Config): void => {
        Object.assign(config, next);
        adapter?.setEnabled(config.enabled);
        adapter?.clearStamps(config.enabled);
        try {
          context.renderer.requestRender();
        } catch {
          // renderer may already be torn down
        }
        notifyApiListeners();
      };
      adapter = createAdapter({
        getConfig,
        now,
        onError: () => notify(),
      });
      adapter.setEnabled(config.enabled);
      unpublishApi = publishApi(getConfig);

      if (typeof context.keymap?.layer === "function") {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "message-timestamps.toggle",
              title: "Toggle message timestamps",
              group: "System",
              palette: true,
              slash: { name: "timestamp" },
              run: async () => {
                try {
                  const next = toggleSetting(config, "enabled");
                  if (persist(next) === null) {
                    notify();
                    return;
                  }
                  applyConfig(next);
                  try {
                    context.ui.toast.show({ message: next.enabled ? "Timestamps on" : "Timestamps off", variant: "info" });
                  } catch {
                    // toasts are best-effort
                  }
                } catch {
                  notify();
                }
              },
            },
            {
              id: "message-timestamps.settings",
              title: "Message timestamp settings",
              group: "System",
              palette: true,
              slash: { name: "timestamp-settings" },
              run: async () => {
                await openSettingsDialog(context.ui.dialog, getConfig, applyConfig, persist, notify);
              },
            },
          ],
        }));
      }

      try {
        panel = createSessionPanel(context.renderer, {
          onToggle: () => {
            config.panelCollapsed = !config.panelCollapsed;
            if (persist(config) === null) {
              config.panelCollapsed = !config.panelCollapsed;
              notify();
              return;
            }
            try {
              context.renderer.requestRender();
            } catch {
              // renderer may already be torn down
            }
          },
        });
        releaseSlot = context.ui.slot({
          append: "sidebar.content",
          render: (): SlotElement => panel?.nodes as unknown as SlotElement,
        });
      } catch {
        notify();
      }

      if (claimed && rendererKey !== null && typeof context.renderer.setFrameCallback === "function") {
        onFrame = async (): Promise<void> => {
          try {
            const sessionID = sessionIDFromRoute(context.ui.router.current());
            if (sessionID === null) {
              return;
            }
            const timeline = toTimeline(context.data.session.message.list(sessionID), config.assistantStartMessages);
            lastSummary = summarizeSession(timeline, now());
            panel?.update(sessionPanelRows(lastSummary, config, now()));
            adapter?.update(sessionID, rootNode(), timeline);
          } catch {
            notify();
          }
        };
        context.renderer.setFrameCallback(onFrame);
        if (typeof context.renderer.requestRender === "function") {
          context.renderer.requestRender();
        }
      }

      const registered = onFrame;
      return () => {
        releaseSlot?.();
        releaseSlot = null;
        if (registered !== null) {
          detach(registered);
        }
        if (rendererKey !== null) {
          releaseFrameCallback(registry, rendererKey);
        }
        adapter?.dispose();
        unpublishApi?.();
        unpublishApi = null;
      };
    } catch {
      releaseSlot?.();
      releaseSlot = null;
      if (onFrame !== null) {
        detach(onFrame);
      }
      if (rendererKey !== null) {
        releaseFrameCallback(registry, rendererKey);
      }
      adapter?.dispose();
      unpublishApi?.();
      unpublishApi = null;
      notify();
      return () => {};
    }
  },
} satisfies Plugin.Definition;

export default plugin;
