import { beforeEach, describe, expect, mock, test } from "bun:test";

const styledState = { fails: true };
mock.module("@opentui/core", () => {
  class MockRGBA {
    r: number;
    g: number;
    b: number;
    a: number;
    constructor(r: number, g: number, b: number, a: number) {
      this.r = r;
      this.g = g;
      this.b = b;
      this.a = a;
    }
    static fromInts(r: number, g: number, b: number, a = 255): MockRGBA {
      return new MockRGBA(r, g, b, a);
    }
  }
  return {
    StyledText: class {
      readonly chunks: unknown[];
      constructor(chunks: unknown[]) {
        if (styledState.fails) {
          throw new Error("styled failure");
        }
        this.chunks = chunks;
      }
    },
    RGBA: MockRGBA,
  };
});
import { createAdapter, resetStampStore } from "../src/adapter.js";
import type { RenderNode } from "../src/adapter.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import type { Config } from "../src/config.js";
import { formatTimestamp } from "../src/timestamps.js";

type FakeNode = RenderNode & {
  readonly items: unknown[];
  clearCalls: number;
  clear?(): void;
  add(child: unknown): FakeNode;
  insertBefore(child: unknown, anchor: unknown): FakeNode;
  remove(child: unknown): FakeNode;
};

function makeNode(id: string | undefined, items: unknown[], isText: boolean): FakeNode {
  const self: FakeNode = {
    id,
    items,
    clearCalls: 0,
    add(child: unknown) {
      items.push(child);
      return self;
    },
    insertBefore(child: unknown, anchor: unknown) {
      const index = items.indexOf(anchor);
      if (index < 0) {
        throw new Error("anchor not found");
      }
      items.splice(index, 0, child);
      return self;
    },
    remove(child: unknown) {
      const index = items.indexOf(child);
      if (index >= 0) {
        items.splice(index, 1);
      }
      return self;
    },
  };
  if (isText) {
    Object.defineProperty(self, "children", {
      get: () => items,
      set: (next: unknown[]) => {
        items.length = 0;
        for (const child of next) {
          items.push(child);
        }
      },
      configurable: true,
    });
    Object.defineProperty(self, "getTextChildren", { value: () => items, configurable: true });
    self.clear = () => {
      items.length = 0;
      self.clearCalls += 1;
    };
  } else {
    Object.defineProperty(self, "children", { value: items, configurable: true });
    Object.defineProperty(self, "getChildren", { value: () => items, configurable: true });
  }
  return self;
}

function container(id?: string, ...children: unknown[]): FakeNode {
  return makeNode(id, children, false);
}

function textLeaf(id?: string, ...children: unknown[]): FakeNode {
  return makeNode(id, children, true);
}

class FakeRGBA {
  r: number;
  g: number;
  b: number;
  a: number;
  constructor(r: number, g: number, b: number, a: number) {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
  }
}

function wrongInsertBefore(leaf: FakeNode, result: unknown): void {
  Object.defineProperty(leaf, "insertBefore", {
    value: (child: unknown, anchor: unknown) => {
      const index = leaf.items.indexOf(anchor);
      if (index < 0) {
        throw new Error("anchor not found");
      }
      leaf.items.splice(index, 0, child);
      return result;
    },
    configurable: true,
  });
}

function withFg(node: FakeNode, fg: unknown): FakeNode {
  Object.defineProperty(node, "fg", { value: fg, configurable: true });
  return node;
}

const ms = Date.UTC(2026, 5, 15, 12, 0, 0);
const now = ms + 3_600_000;

function formatted(at: number): string {
  return formatTimestamp(at, { showDate: true, showSeconds: true }, now);
}

function harness(overrides: Partial<Config> = {}) {
  styledState.fails = true;
  const errors: unknown[] = [];
  const config: Config = { ...DEFAULT_CONFIG, ...overrides };
  const adapter = createAdapter({
    getConfig: () => config,
    now: () => now,
    onError: (error) => errors.push(error),
  });
  return { adapter, errors, config };
}

function userTree(messageID: string, initialText = "hello"): { root: FakeNode; leaf: FakeNode } {
  const leaf = textLeaf(undefined, initialText);
  const inner = container(undefined, leaf);
  const row = container(messageID, inner);
  return { root: container(undefined, row), leaf };
}

function assistantTree(messageID: string): { root: FakeNode; footerLeaf: FakeNode; partLeaf: FakeNode } {
  const partLeaf = textLeaf(undefined, "thinking");
  const partRow = container(`session-part:${messageID}:text:0`, container(undefined, partLeaf));
  const footerLeaf = textLeaf(undefined, "2.0s");
  const footer = container(undefined, footerLeaf);
  return { root: container(undefined, container(undefined, partRow, footer)), footerLeaf, partLeaf };
}

describe("createAdapter real placement", () => {
  beforeEach(() => {
    resetStampStore();
  });

  test("a. user stamp is prepended inside the user text leaf", () => {
    const { adapter, errors } = harness();
    const { root, leaf } = userTree("m1");
    adapter.update("s1", root, [{ id: "m1", role: "user", time: { created: ms } }]);

    expect(errors).toHaveLength(0);
    expect(leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(leaf.items[1]).toBe("hello");
  });

  test("b. missing user row mutates nothing and does not throw", () => {
    const { adapter, errors } = harness();
    const root = container(undefined, container("other"));
    adapter.update("s1", root, [{ id: "m1", role: "user", time: { created: ms } }]);

    expect(errors).toHaveLength(0);
    expect(root.items).toHaveLength(1);
  });

  test("c. assistant footer gets one separator plus stamp string", () => {
    const { adapter } = harness();
    const { root, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);

    expect(footerLeaf.items).toHaveLength(2);
    expect(footerLeaf.items[0]).toBe("2.0s");
    expect(footerLeaf.items[1]).toBe(" · " + formatted(ms + 1000));
  });

  test("d. assistant without time.completed mutates nothing", () => {
    const { adapter, errors } = harness();
    const { root, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [{ id: "a1", role: "assistant", time: { created: ms } }]);

    expect(errors).toHaveLength(0);
    expect(footerLeaf.items).toEqual(["2.0s"]);
  });

  test("assistant start stamp is off by default", () => {
    const { adapter } = harness();
    const { root, partLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms }, textRowID: "session-part:a1:text:0" },
    ]);

    expect(partLeaf.items).toEqual(["thinking"]);
  });

  test("assistant start stamp uses time.created before completion exists", () => {
    const { adapter } = harness({ assistantStartMessages: true });
    const { root, partLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms }, textRowID: "session-part:a1:text:0" },
    ]);

    expect(partLeaf.items).toEqual([formatted(ms) + "\n", "thinking"]);
  });

  test("assistant start and completion stamps are independent", () => {
    const { adapter } = harness({ assistantStartMessages: true });
    const { root, partLeaf, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      {
        id: "a1",
        role: "assistant",
        time: { created: ms, completed: ms + 1000 },
        textRowID: "session-part:a1:text:0",
      },
    ]);

    expect(partLeaf.items).toEqual([formatted(ms) + "\n", "thinking"]);
    expect(footerLeaf.items).toEqual(["2.0s", " · " + formatted(ms + 1000)]);
  });

  test("assistant start stamp is idempotent and cleared with other stamps", () => {
    const { adapter } = harness({ assistantStartMessages: true });
    const { root, partLeaf } = assistantTree("a1");
    const messages = [
      { id: "a1", role: "assistant" as const, time: { created: ms }, textRowID: "session-part:a1:text:0" },
    ];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);
    expect(partLeaf.items).toEqual([formatted(ms) + "\n", "thinking"]);

    adapter.clearStamps();
    expect(partLeaf.items).toEqual(["thinking"]);
  });

  test("assistant start stamp can target the boundary row", () => {
    const { adapter } = harness({ assistantStartMessages: true });
    const leaf = textLeaf(undefined, "hello");
    const root = container(undefined, container("a1", container(undefined, leaf)));
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms }, textRowID: "a1" },
    ]);

    expect(leaf.items).toEqual([formatted(ms) + "\n", "hello"]);
  });

  test("assistant start stamp needs a text row", () => {
    const { adapter } = harness({ assistantStartMessages: true });
    const { root, partLeaf } = assistantTree("a1");
    adapter.update("s1", root, [{ id: "a1", role: "assistant", time: { created: ms } }]);

    expect(partLeaf.items).toEqual(["thinking"]);
  });

  test("e. assistant whose next sibling references another message is skipped", () => {
    const { adapter } = harness();
    const partRow = container("session-part:a1:text:0", container(undefined, textLeaf(undefined, "x")));
    const otherRow = container("a2", container(undefined, textLeaf(undefined, "y")));
    const root = container(undefined, container(undefined, partRow, otherRow));
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
      { id: "a2", role: "assistant", time: { created: ms, completed: ms + 2000 } },
    ]);

    expect(otherRow.items).toHaveLength(1);
  });

  test("f. running update twice adds exactly one stamp per position", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    const assistant = assistantTree("a1");
    const root = container(undefined, user.root, assistant.root);
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);

    expect(user.leaf.items).toHaveLength(2);
    expect(assistant.footerLeaf.items).toHaveLength(2);
  });

  test("g. getTextChildren marks text; a childless box with only children is not text", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined);
    const root = container(undefined, container("m1", container(undefined, leaf)));
    adapter.update("s1", root, [{ id: "m1", role: "user", time: { created: ms } }]);
    expect(leaf.items[0]).toBe(formatted(ms) + "\n");

    const empty = container(undefined);
    const emptyRoot = container(undefined, container("m2", container(undefined, empty)));
    adapter.update("s1", emptyRoot, [{ id: "m2", role: "user", time: { created: ms } }]);
    expect(empty.items).toHaveLength(0);
  });

  test("h. repeated updates keep exactly one footer stamp string", () => {
    const { adapter } = harness();
    const { root, footerLeaf } = assistantTree("a1");
    const messages = [{ id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } }];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);

    expect(footerLeaf.items.filter((item) => typeof item === "string" && item.startsWith(" · "))).toHaveLength(1);
    expect(footerLeaf.items).toHaveLength(2);
  });

  test("i. user text leaf is prepended once, before the original text child", () => {
    const { adapter } = harness();
    const { root, leaf } = userTree("m1");
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);

    expect(leaf.items).toHaveLength(2);
    expect(leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(leaf.items[1]).toBe("hello");
  });
  test("j. recreated host nodes with copied stamps are not stamped twice", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    const assistant = assistantTree("a1");
    const firstRoot = container(undefined, user.root, assistant.root);
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    adapter.update("s1", firstRoot, messages);

    const copy = (items: unknown[]): string[] =>
      items.filter((item): item is string => typeof item === "string");
    const recreatedUserLeaf = textLeaf(undefined, ...copy(user.leaf.items));
    const recreatedFooterLeaf = textLeaf(undefined, ...copy(assistant.footerLeaf.items));
    const recreatedUserRow = container("m1", container(undefined, recreatedUserLeaf));
    const recreatedPartRow = container(
      "session-part:a1:text:0",
      container(undefined, textLeaf(undefined, "thinking")),
    );
    const recreatedRoot = container(
      undefined,
      recreatedUserRow,
      container(undefined, recreatedPartRow, container(undefined, recreatedFooterLeaf)),
    );
    adapter.update("s1", recreatedRoot, messages);

    expect(recreatedUserLeaf.items).toHaveLength(2);
    expect(recreatedFooterLeaf.items).toHaveLength(2);
    expect(
      recreatedFooterLeaf.items.filter((item) => typeof item === "string" && item.startsWith(" · ")),
    ).toHaveLength(1);
  });

  test("k. a different message id in the same session is still stamped", () => {
    const { adapter } = harness();
    const first = userTree("m1");
    adapter.update("s1", container(undefined, first.root), [
      { id: "m1", role: "user", time: { created: ms } },
    ]);

    const m1Leaf = textLeaf(
      undefined,
      ...first.leaf.items.filter((item): item is string => typeof item === "string"),
    );
    const m2Leaf = textLeaf(undefined, "two");
    const secondRoot = container(
      undefined,
      container("m1", container(undefined, m1Leaf)),
      container("m2", container(undefined, m2Leaf)),
    );
    adapter.update("s1", secondRoot, [
      { id: "m1", role: "user", time: { created: ms } },
      { id: "m2", role: "user", time: { created: ms } },
    ]);

    expect(m1Leaf.items).toHaveLength(2);
    expect(m2Leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(m2Leaf.items[1]).toBe("two");
  });
  test("j. recreated host nodes with copied stamps are not stamped twice", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    const assistant = assistantTree("a1");
    const firstRoot = container(undefined, user.root, assistant.root);
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    adapter.update("s1", firstRoot, messages);

    const copy = (items: unknown[]): string[] =>
      items.filter((item): item is string => typeof item === "string");
    const recreatedUserLeaf = textLeaf(undefined, ...copy(user.leaf.items));
    const recreatedFooterLeaf = textLeaf(undefined, ...copy(assistant.footerLeaf.items));
    const recreatedUserRow = container("m1", container(undefined, recreatedUserLeaf));
    const recreatedPartRow = container(
      "session-part:a1:text:0",
      container(undefined, textLeaf(undefined, "thinking")),
    );
    const recreatedRoot = container(
      undefined,
      recreatedUserRow,
      container(undefined, recreatedPartRow, container(undefined, recreatedFooterLeaf)),
    );
    adapter.update("s1", recreatedRoot, messages);

    expect(recreatedUserLeaf.items).toHaveLength(2);
    expect(recreatedFooterLeaf.items).toHaveLength(2);
    expect(
      recreatedFooterLeaf.items.filter((item) => typeof item === "string" && item.startsWith(" · ")),
    ).toHaveLength(1);
  });

  test("k. a different message id in the same session is still stamped", () => {
    const { adapter } = harness();
    const first = userTree("m1");
    adapter.update("s1", container(undefined, first.root), [
      { id: "m1", role: "user", time: { created: ms } },
    ]);

    const m1Leaf = textLeaf(
      undefined,
      ...first.leaf.items.filter((item): item is string => typeof item === "string"),
    );
    const m2Leaf = textLeaf(undefined, "two");
    const secondRoot = container(
      undefined,
      container("m1", container(undefined, m1Leaf)),
      container("m2", container(undefined, m2Leaf)),
    );
    adapter.update("s1", secondRoot, [
      { id: "m1", role: "user", time: { created: ms } },
      { id: "m2", role: "user", time: { created: ms } },
    ]);

    expect(m1Leaf.items).toHaveLength(2);
    expect(m2Leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(m2Leaf.items[1]).toBe("two");
  });
  test("reopened session: nodes rebuilt without stamps are stamped again", () => {
    const { adapter } = harness();
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    const open = (): { user: ReturnType<typeof userTree>; assistant: ReturnType<typeof assistantTree> } => {
      const user = userTree("m1");
      const assistant = assistantTree("a1");
      adapter.update("s1", container(undefined, user.root, assistant.root), messages);
      return { user, assistant };
    };

    const first = open();
    // Another session is shown in between, so the same session is a new signature.
    adapter.update("s2", container(undefined), []);
    const second = open();
    adapter.update("s2", container(undefined), []);
    const third = open();

    for (const view of [first, second, third]) {
      expect(view.user.leaf.items).toHaveLength(2);
      expect(view.user.leaf.items[0]).toBe(formatted(ms) + "\n");
      expect(
        view.assistant.footerLeaf.items.filter((item) => typeof item === "string" && item.startsWith(" · ")),
      ).toHaveLength(1);
    }
  });

  test("reopened session: a styled stamp carried over by the host is not doubled", () => {
    const { adapter } = harness();
    styledState.fails = false;
    try {
      const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
      const user = userTree("m1");
      adapter.update("s1", container(undefined, user.root), messages);
      adapter.update("s2", container(undefined), []);

      const rebuiltLeaf = textLeaf(undefined, ...user.leaf.items);
      const rebuiltRow = container("m1", container(undefined, rebuiltLeaf));
      adapter.update("s1", container(undefined, rebuiltRow), messages);

      expect(rebuiltLeaf.items).toHaveLength(2);
    } finally {
      styledState.fails = true;
    }
  });

  test("l. session id change with the same stamped tree keeps one stamp", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    const root = container(undefined, user.root);
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    adapter.update("s2", root, messages);

    expect(user.leaf.items).toHaveLength(2);
    expect(user.leaf.items[0]).toBe(formatted(ms) + "\n");
  });

  test("m. same message id in two sessions is stamped once per session", () => {
    const { adapter } = harness();
    const first = userTree("m1");
    const second = userTree("m1");
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", container(undefined, first.root), messages);
    adapter.update("s2", container(undefined, second.root), messages);

    expect(first.leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(second.leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(first.leaf.items).toHaveLength(2);
    expect(second.leaf.items).toHaveLength(2);
  });
  test("styled chunk fg is the fixed grey even without a leaf fg", () => {
    const { adapter } = harness();
    styledState.fails = false;
    const { root, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);

    const item = footerLeaf.items[1] as {
      chunks: Array<{ text: string; fg: { r: number; g: number; b: number; a: number } }>;
    };
    expect(typeof item).toBe("object");
    expect(item.chunks[0].text).toBe(" · " + formatted(ms + 1000));
    expect(item.chunks[0].fg.r).toBe(150);
    expect(item.chunks[0].fg.g).toBe(150);
    expect(item.chunks[0].fg.b).toBe(150);
    expect(item.chunks[0].fg.a).toBe(255);
  });

  test("o. falls back to a plain string when StyledText construction throws", () => {
    const { adapter } = harness();
    const { root, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);

    expect(footerLeaf.items[1]).toBe(" · " + formatted(ms + 1000));
  });

  test("p. styled user stamp lands once, before the original child", () => {
    const { adapter } = harness();
    styledState.fails = false;
    const { root, leaf } = userTree("m1");
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);

    const item = leaf.items[0] as { chunks: Array<{ text: string }> };
    expect(typeof item).toBe("object");
    expect(item.chunks[0].text).toBe(formatted(ms) + "\n");
    expect(leaf.items[1]).toBe("hello");
    expect(leaf.items).toHaveLength(2);
  });
  test("two independently created adapters stamp the same message only once", () => {
    const first = harness();
    const second = harness();
    const user = userTree("m1");
    const root = container(undefined, user.root);
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    first.adapter.update("s1", root, messages);
    second.adapter.update("s1", root, messages);

    expect(user.leaf.items).toHaveLength(2);
    expect(
      user.leaf.items.filter((item) => typeof item === "string" && item === formatted(ms) + "\n"),
    ).toHaveLength(1);
  });

  test("stamp appears once per message across repeated updates", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    const assistant = assistantTree("a1");
    const root = container(undefined, user.root, assistant.root);
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);

    expect(user.leaf.items).toHaveLength(2);
    expect(assistant.footerLeaf.items).toHaveLength(2);
  });
  test("no fg anywhere still produces a styled grey stamp", () => {
    const { adapter } = harness();
    styledState.fails = false;
    const { root, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);

    const item = footerLeaf.items[1] as { chunks: Array<{ fg: { r: number; g: number; b: number } }> };
    expect(typeof item).toBe("object");
    expect(item.chunks[0].fg.r).toBe(150);
    expect(item.chunks[0].fg.g).toBe(150);
    expect(item.chunks[0].fg.b).toBe(150);
  });

  test("unchanged message signature performs only one tree walk", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    let walkCalls = 0;
    const countingRoot: RenderNode = {
      getChildren: () => {
        walkCalls += 1;
        return [user.root];
      },
    };
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", countingRoot, messages);
    const firstWalk = walkCalls;
    expect(firstWalk).toBeGreaterThan(0);
    adapter.update("s1", countingRoot, messages);

    expect(walkCalls).toBe(firstWalk);
    expect(user.leaf.items).toHaveLength(2);
  });

  test("new message in the signature triggers a walk and a stamp", () => {
    const { adapter } = harness();
    const first = userTree("m1");
    const second = userTree("m2");
    let walkCalls = 0;
    const countingRoot: RenderNode = {
      getChildren: () => {
        walkCalls += 1;
        return [first.root, second.root];
      },
    };
    adapter.update("s1", countingRoot, [{ id: "m1", role: "user", time: { created: ms } }]);
    const firstWalk = walkCalls;
    adapter.update("s1", countingRoot, [
      { id: "m1", role: "user", time: { created: ms } },
      { id: "m2", role: "user", time: { created: ms } },
    ]);

    expect(walkCalls).toBeGreaterThan(firstWalk);
    expect(second.leaf.items[0]).toBe(formatted(ms) + "\n");
  });
  test("styled chunk fg derives from the leaf fg scaled by 0.85", () => {
    const { adapter } = harness();
    styledState.fails = false;
    const { root, footerLeaf } = assistantTree("a1");
    withFg(footerLeaf, new FakeRGBA(0.7, 0.7, 0.7, 1));
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);

    const item = footerLeaf.items[1] as { chunks: Array<{ fg: FakeRGBA }> };
    expect(item.chunks[0].fg).toBeInstanceOf(FakeRGBA);
    expect(item.chunks[0].fg.r).toBeCloseTo(0.7 * 0.85, 6);
    expect(item.chunks[0].fg.g).toBeCloseTo(0.7 * 0.85, 6);
    expect(item.chunks[0].fg.b).toBeCloseTo(0.7 * 0.85, 6);
    expect(item.chunks[0].fg.a).toBe(1);
  });
  test("disabled adapter performs no insertion", () => {
    const { adapter } = harness({ enabled: false });
    const user = userTree("m1");
    const assistant = assistantTree("a1");
    const root = container(undefined, user.root, assistant.root);
    adapter.update("s1", root, [
      { id: "m1", role: "user", time: { created: ms } },
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);

    expect(user.leaf.items).toEqual(["hello"]);
    expect(assistant.footerLeaf.items).toEqual(["2.0s"]);
  });

  test("clearStamps removes tracked stamps and allows re-stamping", () => {
    const { adapter } = harness();
    const user = userTree("m1");
    const assistant = assistantTree("a1");
    const root = container(undefined, user.root, assistant.root);
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    adapter.update("s1", root, messages);
    expect(user.leaf.items).toHaveLength(2);
    expect(assistant.footerLeaf.items).toHaveLength(2);

    adapter.clearStamps();
    expect(user.leaf.items).toEqual(["hello"]);
    expect(assistant.footerLeaf.items).toEqual(["2.0s"]);

    adapter.update("s1", root, messages);
    expect(user.leaf.items).toHaveLength(2);
    expect(assistant.footerLeaf.items).toHaveLength(2);
  });
  test("shared enabled flag and clearStamps apply across adapters", () => {
    const first = harness().adapter;
    const second = harness().adapter;
    const a = userTree("m1");
    first.update("s1", container(undefined, a.root), [{ id: "m1", role: "user", time: { created: ms } }]);
    expect(a.leaf.items).toHaveLength(2);

    first.setEnabled(false);
    first.clearStamps();
    expect(a.leaf.items).toEqual(["hello"]);

    const b = userTree("m2");
    second.update("s1", container(undefined, b.root), [{ id: "m2", role: "user", time: { created: ms } }]);
    expect(b.leaf.items).toEqual(["hello"]);

    first.setEnabled(true);
    first.clearStamps();
    const c = userTree("m1");
    first.update("s1", container(undefined, c.root), [{ id: "m1", role: "user", time: { created: ms } }]);
    const d = userTree("m2");
    second.update("s1", container(undefined, d.root), [{ id: "m2", role: "user", time: { created: ms } }]);
    expect(c.leaf.items).toHaveLength(2);
    expect(d.leaf.items).toHaveLength(2);

    first.clearStamps();
    expect(c.leaf.items).toEqual(["hello"]);
    expect(d.leaf.items).toEqual(["hello"]);
  });
  test("clearStamps keeps original text order and allows restamping", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined, "hello", "world");
    const root = container(undefined, container("m1", container(undefined, leaf)));
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(3);

    adapter.clearStamps();
    expect(leaf.items).toEqual(["hello", "world"]);
    expect(leaf.clearCalls).toBe(1);

    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(3);
    expect(leaf.items[1]).toBe("hello");
    expect(leaf.items[2]).toBe("world");
  });

  test("clearStamps falls back to the children setter without clear", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined, "hello");
    (leaf as { clear?: unknown }).clear = undefined;
    const root = container(undefined, container("m1", container(undefined, leaf)));
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(2);

    adapter.clearStamps();
    expect(leaf.items).toEqual(["hello"]);
    expect(leaf.clearCalls).toBe(0);
  });
  test("positional clearStamps removes only inserted entries from opaque children", () => {
    const { adapter } = harness();
    const body = [{ tag: "a" }, { tag: "b" }];
    const leaf = textLeaf(undefined, ...body);
    const root = container(undefined, container("m1", container(undefined, leaf)));
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(3);

    adapter.clearStamps();
    expect(leaf.items).toEqual(body);
    expect(leaf.clearCalls).toBe(1);

    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(3);
  });

  test("two stamp cycles keep exactly one stamp and positional order", () => {
    const { adapter } = harness();
    const body = [{ tag: "body" }];
    const leaf = textLeaf(undefined, ...body);
    const assistant = assistantTree("a1");
    const root = container(undefined, container("m1", container(undefined, leaf)), assistant.root);
    const messages = [
      { id: "m1", role: "user" as const, time: { created: ms } },
      { id: "a1", role: "assistant" as const, time: { created: ms, completed: ms + 1000 } },
    ];
    adapter.update("s1", root, messages);
    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(2);
    expect(assistant.footerLeaf.items).toHaveLength(2);

    adapter.clearStamps();
    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(2);
    expect(typeof leaf.items[0]).toBe("string");
    expect(leaf.items[1]).toBe(body[0]);
    expect(assistant.footerLeaf.items).toHaveLength(2);
  });

  test("stale leaf does not throw during clearStamps", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined, "hello");
    const root = container(undefined, container("m1", container(undefined, leaf)));
    adapter.update("s1", root, [{ id: "m1", role: "user", time: { created: ms } }]);
    Object.defineProperty(leaf, "getTextChildren", {
      value: () => {
        throw new Error("stale");
      },
      configurable: true,
    });

    expect(() => adapter.clearStamps()).not.toThrow();
    expect(leaf.clearCalls).toBe(0);
  });
  test("user insertBefore number return value is ignored for tracking", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined, "hello");
    wrongInsertBefore(leaf, 1);
    const root = container(undefined, container("m1", container(undefined, leaf)));
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);
    expect(leaf.items).toHaveLength(2);

    adapter.clearStamps();
    expect(leaf.items).toEqual(["hello"]);
  });

  test("user insertBefore undefined return value is ignored for tracking", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined, "hello");
    wrongInsertBefore(leaf, undefined);
    const root = container(undefined, container("m1", container(undefined, leaf)));
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);

    adapter.clearStamps();
    expect(leaf.items).toEqual(["hello"]);
  });

  test("two toggle cycles with a wrong insertBefore return keep one stamp", () => {
    const { adapter } = harness();
    const leaf = textLeaf(undefined, "hello");
    wrongInsertBefore(leaf, 1);
    const root = container(undefined, container("m1", container(undefined, leaf)));
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    adapter.update("s1", root, messages);

    adapter.setEnabled(false);
    adapter.clearStamps(false);
    adapter.setEnabled(true);
    adapter.clearStamps(true);
    adapter.update("s1", root, messages);

    expect(leaf.items).toHaveLength(2);
    expect(leaf.items[1]).toBe("hello");
  });

  test("appendStamp resolves the appended index by identity", () => {
    const { adapter } = harness();
    const { root, footerLeaf } = assistantTree("a1");
    adapter.update("s1", root, [
      { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
    ]);
    expect(footerLeaf.items).toHaveLength(2);

    adapter.clearStamps();
    expect(footerLeaf.items).toEqual(["2.0s"]);
  });

  for (const completed of [1e300, Number.NaN, Number.POSITIVE_INFINITY]) {
    test(`out-of-range completion (${String(completed)}) is skipped without disabling the adapter`, () => {
      const { adapter, errors } = harness();
      const bad = assistantTree("a1");
      expect(() =>
        adapter.update("s1", bad.root, [
          { id: "a1", role: "assistant", time: { created: ms, completed } },
        ]),
      ).not.toThrow();
      expect(errors).toHaveLength(0);
      expect(bad.footerLeaf.items).toEqual(["2.0s"]);

      const good = assistantTree("a1");
      adapter.update("s2", good.root, [
        { id: "a1", role: "assistant", time: { created: ms, completed: ms + 1000 } },
      ]);
      expect(errors).toHaveLength(0);
      expect(good.footerLeaf.items).toEqual(["2.0s", " · " + formatted(ms + 1000)]);
    });
  }

  test("malformed pre-seeded store is replaced and update keeps working", () => {
    const key = Symbol.for("message-timestamps.stamps");
    Object.defineProperty(globalThis, key, {
      value: { stamped: {}, signature: null, enabled: true, inserted: [], userStamped: new WeakSet(), footerStamped: new WeakSet() },
      configurable: true,
      writable: true,
    });
    const { adapter, errors } = harness();
    const user = userTree("m1");
    expect(() =>
      adapter.update("s1", container(undefined, user.root), [
        { id: "m1", role: "user", time: { created: ms } },
      ]),
    ).not.toThrow();

    const next = userTree("m2");
    adapter.update("s1", container(undefined, next.root), [
      { id: "m1", role: "user", time: { created: ms } },
      { id: "m2", role: "user", time: { created: ms } },
    ]);
    expect(errors).toHaveLength(0);
    expect(user.leaf.items[0]).toBe(formatted(ms) + "\n");
    expect(next.leaf.items[0]).toBe(formatted(ms) + "\n");
    const installed = Object.getOwnPropertyDescriptor(globalThis, key);
    expect(installed !== undefined && installed.value instanceof Object && (installed.value as { stamped: unknown }).stamped instanceof Set).toBe(true);
  });

  test("hostile Object.prototype getter for the store key is not adopted", () => {
    const key = Symbol.for("message-timestamps.stamps");
    let read = false;
    Object.defineProperty(Object.prototype, key, {
      get: () => {
        read = true;
        return {
          stamped: { has: () => false },
          signature: null,
          enabled: true,
          inserted: [],
          userStamped: new WeakSet(),
          footerStamped: new WeakSet(),
        };
      },
      configurable: true,
    });
    try {
      const { adapter, errors } = harness();
      const user = userTree("m1");
      adapter.update("s1", container(undefined, user.root), [
        { id: "m1", role: "user", time: { created: ms } },
      ]);

      expect(read).toBe(false);
      expect(errors).toHaveLength(0);
      expect(user.leaf.items[0]).toBe(formatted(ms) + "\n");
      const own = Object.getOwnPropertyDescriptor(globalThis, key);
      expect(own !== undefined && "value" in own).toBe(true);
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
  });

  test("a legitimate shared store is reused and still dedupes across adapters", () => {
    const key = Symbol.for("message-timestamps.stamps");
    const first = harness();
    const installed = Object.getOwnPropertyDescriptor(globalThis, key);
    expect(installed !== undefined && "value" in installed).toBe(true);

    const second = harness();
    const reused = Object.getOwnPropertyDescriptor(globalThis, key);
    expect(reused?.value).toBe(installed?.value);

    const user = userTree("m1");
    const root = container(undefined, user.root);
    const messages = [{ id: "m1", role: "user" as const, time: { created: ms } }];
    first.adapter.update("s1", root, messages);
    second.adapter.update("s1", root, messages);

    expect(user.leaf.items).toHaveLength(2);
  });
});
