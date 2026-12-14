// A small service for other TUI plugins: the time format this plugin is set to.
//
// OpenCode gives TUI plugins no way to import one another, so the service is
// published on globalThis under a well-known symbol. A consumer looks it up at
// the moment it needs it, and works without it when this plugin is not loaded:
//
//   const api = (globalThis as Record<symbol, unknown>)[Symbol.for("message-timestamps.api")]
//
// The plugin knows nothing about its consumers. It hands out text; each
// consumer draws it in its own part of the screen.
import type { Config } from "./config.js";
import { formatTimestamp } from "./timestamps.js";

export const API_KEY = Symbol.for("message-timestamps.api");
const LISTENERS_KEY = Symbol.for("message-timestamps.api.listeners");

export const API_VERSION = 1;

export interface MessageTimestampsApi {
  /** Raised when the meaning of a member changes. Check it before use. */
  readonly version: typeof API_VERSION;
  /** False while timestamps are switched off, for example with /timestamp. */
  enabled(): boolean;
  /**
   * Formats a time (milliseconds since the epoch) with the current settings,
   * exactly as message timestamps are shown: the clock time, with the date in
   * front when dates are on and the time is not from today.
   */
  format(ms: number, now?: number): string;
  /**
   * Calls `listener` after the settings change. Returns a function that stops
   * it. A subscription outlives a reload of this plugin.
   */
  subscribe(listener: () => void): () => void;
}

type Listener = () => void;

// Listeners live outside the service object, so a reloaded plugin still reaches
// the consumers that subscribed to its previous generation.
function listeners(): Set<Listener> {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, LISTENERS_KEY);
    const candidate: unknown = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
    if (candidate instanceof Set) {
      return candidate as Set<Listener>;
    }
  } catch {
    // fall through to a fresh set
  }
  const created = new Set<Listener>();
  try {
    Object.defineProperty(globalThis, LISTENERS_KEY, {
      value: created,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // a slot that cannot be written leaves the service without change notices
  }
  return created;
}

/** Tells every subscriber that the settings changed. A failing listener does not stop the others. */
export function notifyApiListeners(): void {
  for (const listener of [...listeners()]) {
    try {
      listener();
    } catch {
      // a consumer's error is its own
    }
  }
}

const MAX_DATE_MS = 8.64e15;

// Same bounds as the adapter's positive(): a real instant inside the Date range.
function checkTime(ms: number): void {
  if (typeof ms !== "number") {
    throw new TypeError("message-timestamps: format() needs a time in milliseconds");
  }
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) {
    throw new RangeError("message-timestamps: format() needs a time within the Date range");
  }
}

/** Builds the service around the plugin's live settings. */
export function createApi(getConfig: () => Config): MessageTimestampsApi {
  return Object.freeze({
    version: API_VERSION,
    enabled: (): boolean => getConfig().enabled,
    format: (ms: number, now: number = Date.now()): string => {
      checkTime(ms);
      const config = getConfig();
      return formatTimestamp(
        ms,
        {
          showDate: config.showDate,
          showSeconds: config.showSeconds,
          dateFormat: config.dateFormat,
          datePattern: config.datePattern,
          hourFormat: config.hourFormat,
        },
        now,
      );
    },
    subscribe: (listener: Listener): (() => void) => {
      const set = listeners();
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
  });
}

/**
 * Publishes the service and tells subscribers it is there. Returns a function
 * that withdraws it, unless a newer generation of the plugin has published its
 * own in the meantime.
 */
export function publishApi(getConfig: () => Config): () => void {
  const api = createApi(getConfig);
  try {
    Object.defineProperty(globalThis, API_KEY, {
      value: api,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    return () => {};
  }
  notifyApiListeners();
  return () => {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, API_KEY);
      if (descriptor !== undefined && "value" in descriptor && descriptor.value === api) {
        Reflect.deleteProperty(globalThis, API_KEY);
        notifyApiListeners();
      }
    } catch {
      // nothing to withdraw
    }
  };
}

/** The published service, or undefined when the plugin is not loaded or speaks another version. */
export function getApi(): MessageTimestampsApi | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, API_KEY);
    const candidate: unknown = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as { version?: unknown }).version === API_VERSION &&
      typeof (candidate as { format?: unknown }).format === "function"
    ) {
      return candidate as MessageTimestampsApi;
    }
  } catch {
    // an unreadable slot means no service
  }
  return undefined;
}
