import { RGBA, StyledText } from "@opentui/core";
import type { TextChunk } from "@opentui/core";
import { isEnabled } from "./config.js";
import type { Config } from "./config.js";
import { formatTimestamp } from "./timestamps.js";

export interface RenderNode {
  readonly id?: string;
  readonly children?: readonly unknown[];
  readonly fg?: unknown;
  add?(child: unknown): unknown;
  insertBefore?(child: unknown, anchor: unknown): unknown;
  remove?(child: unknown): unknown;
  clear?(): void;
  destroy?(): void;
  getChildren?(): readonly unknown[];
  getTextChildren?(): readonly unknown[];
}

export type TimelineMessage = {
  id: string;
  role: "user" | "assistant";
  time?: { created?: number; completed?: number };
  /** Render-tree row holding the first non-empty assistant text part. */
  textRowID?: string;
};

export type AdapterDeps = {
  getConfig: () => Config;
  now?: () => number;
  onError?: (error: unknown) => void;
};

export type Adapter = {
  update(sessionID: string, root: RenderNode, messages: readonly TimelineMessage[]): void;
  setEnabled(enabled: boolean): void;
  clearStamps(resetDedupe?: boolean): void;
  dispose(): void;
};

const SEPARATOR = " · ";
const USER_SUFFIX = "\n";
const ASSISTANT_START_SUFFIX = "\n";

export type TextStamp = string | object;

const STAMP_KEY = Symbol.for("message-timestamps.stamps");

interface StampStore {
  stamped: Set<string>;
  // The stamp text last placed for each stamped message, by the same key.
  texts: Map<string, string>;
  signature: string | null;
  enabled: boolean;
  inserted: Array<{ leaf: RenderNode; start: number; count: number }>;
  userStamped: WeakSet<object>;
  footerStamped: WeakSet<object>;
}

function createStampStore(): StampStore {
  return {
    stamped: new Set<string>(),
    texts: new Map<string, string>(),
    signature: null,
    enabled: true,
    inserted: [],
    userStamped: new WeakSet<object>(),
    footerStamped: new WeakSet<object>(),
  };
}

function ownDataValue(target: object, key: PropertyKey): { ok: boolean; value: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  return descriptor !== undefined && "value" in descriptor
    ? { ok: true, value: descriptor.value }
    : { ok: false, value: undefined };
}

// Only a plain own-property store with genuine data fields is safe to share.
function isWellFormedStore(value: unknown): value is StampStore {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const stamped = ownDataValue(value, "stamped");
  const texts = ownDataValue(value, "texts");
  const signature = ownDataValue(value, "signature");
  const enabled = ownDataValue(value, "enabled");
  const inserted = ownDataValue(value, "inserted");
  const userStamped = ownDataValue(value, "userStamped");
  const footerStamped = ownDataValue(value, "footerStamped");
  return (
    stamped.ok &&
    stamped.value instanceof Set &&
    texts.ok &&
    texts.value instanceof Map &&
    signature.ok &&
    (typeof signature.value === "string" || signature.value === null) &&
    enabled.ok &&
    typeof enabled.value === "boolean" &&
    inserted.ok &&
    Array.isArray(inserted.value) &&
    userStamped.ok &&
    userStamped.value instanceof WeakSet &&
    footerStamped.ok &&
    footerStamped.value instanceof WeakSet
  );
}

function getStampStore(): StampStore {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, STAMP_KEY);
    const candidate: unknown = descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
    if (isWellFormedStore(candidate)) {
      return candidate;
    }
  } catch {
    // A hostile or proxied slot falls through to a fresh store.
  }
  const created = createStampStore();
  try {
    Object.defineProperty(globalThis, STAMP_KEY, {
      value: created,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // A non-replaceable slot cannot be fixed; use the private store instead.
  }
  return created;
}

export function resetStampStore(): void {
  Reflect.deleteProperty(globalThis, STAMP_KEY);
}

type StampChunk = {
  readonly __isChunk: true;
  readonly text: string;
  readonly fg?: unknown;
};

// Host text nodes accept strings or branded StyledText; the brand symbol is global.
function stampValue(text: string, fg: unknown): TextStamp {
  try {
    const chunks: StampChunk[] = [{ __isChunk: true, text, ...(fg ? { fg } : {}) }];
    return new StyledText(chunks as unknown as TextChunk[]);
  } catch {
    return text;
  }
}

export function stampColor(node: unknown): unknown {
  try {
    const record = typeof node === "object" && node !== null ? (node as Record<string, unknown>) : null;
    const fg = record === null ? undefined : record.fg;
    if (typeof fg === "object" && fg !== null) {
      const colour = fg as Record<string, unknown>;
      const { r, g, b, a } = colour;
      if (typeof r === "number" && typeof g === "number" && typeof b === "number" && typeof a === "number") {
        const prototype = Object.getPrototypeOf(fg) as { constructor?: unknown } | null;
        const ctor = prototype === null ? undefined : prototype.constructor;
        if (typeof ctor === "function") {
          return new (ctor as new (r: number, g: number, b: number, a: number) => unknown)(
            r * 0.85,
            g * 0.85,
            b * 0.85,
            a,
          );
        }
      }
    }
  } catch {
    // diagnostics are best-effort
  }
  try {
    return RGBA.fromInts(150, 150, 150, 255);
  } catch {
    return { r: 150, g: 150, b: 150, a: 255 };
  }
}

function appendStamp(node: RenderNode, child: TextStamp): { start: number; count: number } | null {
  if (node.add === undefined) {
    return null;
  }
  const before = textChildList(node).length;
  try {
    node.add(child);
    const list = textChildList(node);
    const index = list.indexOf(child);
    return { start: index >= 0 ? index : before, count: 1 };
  } catch {
    return null;
  }
}

function isRenderNode(value: unknown): value is RenderNode {
  return typeof value === "object" && value !== null;
}

function childList(node: RenderNode): readonly unknown[] {
  if (Array.isArray(node.children)) {
    return node.children;
  }
  if (node.getChildren !== undefined) {
    const children = node.getChildren();
    if (Array.isArray(children)) {
      return children;
    }
  }
  return [];
}

function textChildList(node: RenderNode): readonly unknown[] {
  try {
    if (node.getTextChildren !== undefined) {
      const children = node.getTextChildren();
      if (Array.isArray(children)) {
        return children;
      }
    }
  } catch {
    return [];
  }
  return [];
}

const MAX_DATE_MS = 8.64e15;

function positive(value: number | undefined): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    Math.abs(value) <= MAX_DATE_MS
    ? value
    : null;
}

// Only TextRenderable exposes getTextChildren; boxes may own a children array too.
function isTextLeaf(node: RenderNode): boolean {
  try {
    return typeof node.getTextChildren === "function";
  } catch {
    return false;
  }
}

function isContainer(node: RenderNode): boolean {
  try {
    return typeof node.getChildren === "function";
  } catch {
    return false;
  }
}

function findNodeByID(root: RenderNode, targetID: string): RenderNode | null {
  const seen = new Set<object>();
  const stack: RenderNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined || seen.has(node)) {
      continue;
    }
    seen.add(node);
    if (node.id === targetID) {
      return node;
    }
    const children = childList(node);
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (isRenderNode(child) && !seen.has(child)) {
        stack.push(child);
      }
    }
  }
  return null;
}

function findLastMatch(root: RenderNode, predicate: (node: RenderNode) => boolean): RenderNode | null {
  let match: RenderNode | null = null;
  const seen = new Set<object>();
  const stack: RenderNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined || seen.has(node)) {
      continue;
    }
    seen.add(node);
    if (predicate(node)) {
      match = node;
    }
    const children = childList(node);
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (isRenderNode(child) && !seen.has(child)) {
        stack.push(child);
      }
    }
  }
  return match;
}

function buildParentMap(root: RenderNode): Map<RenderNode, RenderNode> {
  const parents = new Map<RenderNode, RenderNode>();
  const seen = new Set<object>();
  const stack: RenderNode[] = [root];
  while (stack.length > 0 && parents.size < 4000) {
    const node = stack.pop();
    if (node === undefined || seen.has(node)) {
      continue;
    }
    seen.add(node);
    const children = childList(node);
    for (const child of children) {
      if (!isRenderNode(child) || seen.has(child) || parents.has(child)) {
        continue;
      }
      parents.set(child, node);
      stack.push(child);
    }
  }
  return parents;
}

function findTextLeafDescendant(start: RenderNode, maxDepth: number, cap: number): RenderNode | null {
  const seen = new Set<object>();
  const queue: Array<{ node: RenderNode; depth: number }> = [];
  for (const child of childList(start)) {
    if (isRenderNode(child)) {
      queue.push({ node: child, depth: 1 });
    }
  }
  let visited = 0;
  while (queue.length > 0 && visited < cap) {
    const entry = queue.shift();
    if (entry === undefined || seen.has(entry.node)) {
      continue;
    }
    seen.add(entry.node);
    visited += 1;
    if (isTextLeaf(entry.node)) {
      return entry.node;
    }
    if (entry.depth >= maxDepth) {
      continue;
    }
    for (const child of childList(entry.node)) {
      if (isRenderNode(child) && !seen.has(child)) {
        queue.push({ node: child, depth: entry.depth + 1 });
      }
    }
  }
  return null;
}

// The text of one text child: a plain string, a StyledText (chunks), or a host
// text node that exposes its text or its own children.
function childText(child: unknown, depth = 0): string | null {
  if (typeof child === "string") {
    return child;
  }
  if (typeof child !== "object" || child === null || depth > 2) {
    return null;
  }
  try {
    const record = child as Record<string, unknown>;
    if (Array.isArray(record.chunks)) {
      return record.chunks
        .map((chunk) =>
          typeof chunk === "object" && chunk !== null && typeof (chunk as { text?: unknown }).text === "string"
            ? (chunk as { text: string }).text
            : "",
        )
        .join("");
    }
    if (typeof record.text === "string") {
      return record.text;
    }
    if (typeof record.plainText === "string") {
      return record.plainText;
    }
    if (Array.isArray(record.children)) {
      return record.children.map((entry) => childText(entry, depth + 1) ?? "").join("");
    }
  } catch {
    // an opaque host node carries no readable text
  }
  return null;
}

// A message that was stamped before can meet a new leaf in two ways. The host
// rebuilt the leaf and carried the old stamp over: stamping again would show the
// time twice. Or the host built the leaf from scratch, as it does when a session
// is opened again: then the leaf has no stamp and needs one. Only the first case
// counts as already stamped.
function carriesStamp(store: StampStore, key: string, leaf: RenderNode): boolean {
  if (!store.stamped.has(key)) {
    return false;
  }
  const text = store.texts.get(key);
  if (text === undefined) {
    return false;
  }
  return textChildList(leaf).some((child) => childText(child) === text);
}

function signatureOf(sessionID: string, messages: readonly TimelineMessage[]): string {
  const lastID = messages.length > 0 ? messages[messages.length - 1].id : "-";
  let started = 0;
  let completed = 0;
  let textRows = "";
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    if (positive(message.time?.created) !== null) {
      started += 1;
    }
    if (positive(message.time?.completed) !== null) {
      completed += 1;
    }
    if (message.textRowID !== undefined) {
      textRows += `${message.id}:${message.textRowID};`;
    }
  }
  return `${sessionID}|${messages.length}|${lastID}|${started}|${completed}|${textRows}`;
}

function referencesOtherMessage(
  nodeID: string,
  currentID: string,
  messages: readonly TimelineMessage[],
): boolean {
  for (const message of messages) {
    if (message.id === currentID) {
      continue;
    }
    if (nodeID === message.id || nodeID.startsWith(`session-part:${message.id}:`)) {
      return true;
    }
  }
  return false;
}

export function createAdapter(deps: AdapterDeps): Adapter {
  let failed = false;
  const store = getStampStore();

  const clearStamps = (resetDedupe = true): void => {
    const tracked = new Map<RenderNode, Array<{ start: number; count: number }>>();
    for (const entry of store.inserted) {
      const entries = tracked.get(entry.leaf) ?? [];
      entries.push({ start: entry.start, count: entry.count });
      tracked.set(entry.leaf, entries);
    }
    for (const [leaf, entries] of tracked) {
      entries.sort((left, right) => right.start - left.start);
      for (const entry of entries) {
        try {
          const children = textChildList(leaf);
          if (children.length < entry.start + entry.count) {
            continue;
          }
          const kept = children.slice(0, entry.start).concat(children.slice(entry.start + entry.count));
          let cleared = false;
          try {
            leaf.clear?.();
            cleared = typeof leaf.clear === "function";
          } catch {
            cleared = false;
          }
          if (!cleared) {
            try {
              (leaf as unknown as Record<string, unknown>).children = kept;
            } catch {
              // stale or detached nodes are ignored
            }
            continue;
          }
          for (const child of kept) {
            try {
              leaf.add?.(child);
            } catch {
              // stale or detached nodes are ignored
            }
          }
        } catch {
          // stale or detached nodes are ignored
        }
      }
    }
    store.inserted.length = 0;
    if (resetDedupe) {
      store.userStamped = new WeakSet<object>();
      store.footerStamped = new WeakSet<object>();
      store.stamped.clear();
      store.texts.clear();
      store.signature = null;
    }
  };

  const setEnabled = (enabled: boolean): void => {
    store.enabled = enabled;
    store.signature = null;
  };

  const fail = (error: unknown): void => {
    if (failed) {
      return;
    }
    failed = true;
    deps.onError?.(error);
  };

  const textFor = (ms: number, config: Config, now: number): string =>
    formatTimestamp(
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

  const applyUser = (
    root: RenderNode,
    sessionID: string,
    message: TimelineMessage,
    config: Config,
    now: number,
  ): void => {
    if (!isEnabled(config, "user")) {
      return;
    }
    const ms = positive(message.time?.created);
    if (ms === null) {
      return;
    }
    const row = findNodeByID(root, message.id);
    if (row === null) {
      return;
    }
    const leaf = findTextLeafDescendant(row, 6, 200);
    if (leaf === null) {
      return;
    }
    const key = `u:${sessionID}:${message.id}`;
    if (store.userStamped.has(leaf) || carriesStamp(store, key, leaf)) {
      store.userStamped.add(leaf);
      return;
    }
    const value = textFor(ms, config, now) + USER_SUFFIX;
    const first = textChildList(leaf)[0];
    const fg = stampColor(leaf);
    const place = (child: TextStamp): { start: number; count: number } | null => {
      try {
        if (first !== undefined && leaf.insertBefore !== undefined) {
          leaf.insertBefore(child, first);
          const list = textChildList(leaf);
          const index = list.indexOf(child);
          return { start: index >= 0 ? index : 0, count: 1 };
        }
      } catch {
        return null;
      }
      return appendStamp(leaf, child);
    };
    const styled = stampValue(value, fg);
    const placement = place(styled) ?? place(value);
    if (placement === null) {
      return;
    }
    store.inserted.push({ leaf, start: placement.start, count: placement.count });
    store.userStamped.add(leaf);
    store.stamped.add(key);
    store.texts.set(key, value);
  };

  const applyAssistantStart = (
    root: RenderNode,
    sessionID: string,
    message: TimelineMessage,
    config: Config,
    now: number,
  ): void => {
    if (!isEnabled(config, "assistantStart")) {
      return;
    }
    const ms = positive(message.time?.created);
    const rowID = message.textRowID;
    if (ms === null || rowID === undefined) {
      return;
    }
    const row = findNodeByID(root, rowID);
    if (row === null) {
      return;
    }
    const leaf = findTextLeafDescendant(row, 6, 200);
    if (leaf === null) {
      return;
    }
    const key = `as:${sessionID}:${message.id}`;
    if (carriesStamp(store, key, leaf)) {
      return;
    }
    const value = textFor(ms, config, now) + ASSISTANT_START_SUFFIX;
    const first = textChildList(leaf)[0];
    const fg = stampColor(leaf);
    const place = (child: TextStamp): { start: number; count: number } | null => {
      try {
        if (first !== undefined && leaf.insertBefore !== undefined) {
          leaf.insertBefore(child, first);
          const list = textChildList(leaf);
          const index = list.indexOf(child);
          return { start: index >= 0 ? index : 0, count: 1 };
        }
      } catch {
        return null;
      }
      return appendStamp(leaf, child);
    };
    const styled = stampValue(value, fg);
    const placement = place(styled) ?? place(value);
    if (placement === null) {
      return;
    }
    store.inserted.push({ leaf, start: placement.start, count: placement.count });
    store.stamped.add(key);
    store.texts.set(key, value);
  };

  const applyAssistant = (
    root: RenderNode,
    sessionID: string,
    parentMap: Map<RenderNode, RenderNode>,
    message: TimelineMessage,
    config: Config,
    now: number,
    messages: readonly TimelineMessage[],
  ): void => {
    if (!isEnabled(config, "assistant")) {
      return;
    }
    const ms = positive(message.time?.completed);
    if (ms === null) {
      return;
    }
    const prefix = `session-part:${message.id}:`;
    const lastRow = findLastMatch(root, (node) => {
      if (typeof node.id !== "string") {
        return false;
      }
      return node.id === message.id || node.id.startsWith(prefix);
    });
    if (lastRow === null) {
      return;
    }
    const parent = parentMap.get(lastRow);
    if (parent === undefined) {
      return;
    }
    const siblings = childList(parent);
    const index = siblings.indexOf(lastRow);
    if (index < 0) {
      return;
    }
    const candidate = siblings[index + 1];
    if (!isRenderNode(candidate)) {
      return;
    }
    if (!isContainer(candidate) || isTextLeaf(candidate)) {
      return;
    }
    if (typeof candidate.id === "string" && referencesOtherMessage(candidate.id, message.id, messages)) {
      return;
    }
    const leaf = findTextLeafDescendant(candidate, 2, 20);
    if (leaf === null || leaf.add === undefined) {
      return;
    }
    const key = `a:${sessionID}:${message.id}`;
    if (store.footerStamped.has(leaf) || carriesStamp(store, key, leaf)) {
      store.footerStamped.add(leaf);
      return;
    }
    const value = SEPARATOR + textFor(ms, config, now);
    const fg = stampColor(leaf);
    const styled = stampValue(value, fg);
    const placement = appendStamp(leaf, styled) ?? appendStamp(leaf, value);
    if (placement === null) {
      return;
    }
    store.inserted.push({ leaf, start: placement.start, count: placement.count });
    store.footerStamped.add(leaf);
    store.stamped.add(key);
    store.texts.set(key, value);
  };

  const update = (sessionID: string, root: RenderNode, messages: readonly TimelineMessage[]): void => {
    if (failed || !store.enabled) {
      return;
    }
    const signature = signatureOf(sessionID, messages);
    if (store.signature === signature) {
      return;
    }
    store.signature = signature;
    try {
      const config = deps.getConfig();
      const now = deps.now?.() ?? Date.now();
      const parentMap = buildParentMap(root);
      for (const message of messages) {
        if (message.role === "user") {
          applyUser(root, sessionID, message, config, now);
        } else {
          applyAssistantStart(root, sessionID, message, config, now);
          applyAssistant(root, sessionID, parentMap, message, config, now, messages);
        }
      }
    } catch (error) {
      fail(error);
    }
  };

  const dispose = (): void => {};

  return { update, setEnabled, clearStamps, dispose };
}
