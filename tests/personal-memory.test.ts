import { test, expect, vi, afterEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { PersonalMemoryService } from "../src/main/personal-memory";
import type { SessionDigest } from "../src/main/overview";
import { schemas } from "../src/main/validation";

const roots: string[] = [];
const services: PersonalMemoryService[] = [];
afterEach(async () => {
  services.splice(0).forEach((m) => m.stop());
  for (const dir of roots.splice(0))
    await rm(dir, { recursive: true, force: true });
  vi.useRealTimers();
});
type Request = { systemPrompt: string; messages: { content: string }[] };
type Input = string[] | { lines: unknown[]; facts: string[] };
const reply = (text: string, stopReason = "stop") => ({
  stopReason,
  usage: { totalTokens: 42 },
  content: [{ type: "text", text }],
});
async function setup(offset = -1000) {
  const dir = await mkdtemp(join(tmpdir(), "wl-memory-"));
  roots.push(dir);
  const models = [
    { provider: "local", model: "first" },
    { provider: "local", model: "second" },
  ];
  const composed = {
    next: (input: Input): string =>
      Array.isArray(input)
        ? ["## Preferences", ...input.map((f) => `- ${f}`)].join("\n")
        : JSON.stringify({ add: input.facts }),
  };
  const facts = async () => ({
    stopReason: "stop",
    usage: { totalTokens: 42 },
    content: [
      {
        type: "text",
        text: JSON.stringify([
          { text: "Concise replies", refs: [1, 2] },
          { text: "Concise replies.", refs: [1] },
          { text: "Private project", refs: [1, 2] },
          { text: "Single", refs: [2] },
          { text: "Fake", refs: [100] },
        ]),
      },
    ],
  });
  // The first request finds facts; the second writes the document.
  const completeSimple = vi.fn(async (_model: unknown, request: Request) =>
    /^You (?:write|keep)/.test(request.systemPrompt)
      ? reply(composed.next(JSON.parse(request.messages[0].content)))
      : facts(),
  );
  const data = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    prompts: [
      { text: "Short answers please", at: Date.now() + offset + 100 },
      { text: "password=example", at: Date.now() + offset + 150 },
      { text: "abandoned", at: Date.now() + offset + 200, inactive: true },
    ],
  })) as SessionDigest[];
  const create = () => {
    const service = new PersonalMemoryService(
      dir,
      { getModel: () => ({}), completeSimple } as unknown as ModelRuntime,
      () => models[0],
      (s) => s,
      async () => data,
      () => false,
    );
    services.push(service);
    return service;
  };
  return { m: create(), create, completeSimple, models, composed, data, dir };
}
test("isolated storage, opt out, excluded chats and stale writes", async () => {
  const { m, create } = await setup();
  await m.change(0, { action: "put", text: "Short replies" });
  await expect(
    m.change(0, { action: "write", base: "", text: "" }),
  ).rejects.toThrow("MEMORY_CHANGED");
  await expect(
    m.change(1, { action: "put", text: "password=123" }),
  ).rejects.toThrow("MEMORY_SENSITIVE");
  await expect(
    m.change(1, { action: "put", text: "short replies." }),
  ).rejects.toThrow("MEMORY_DUPLICATE");
  await m.exclude("private");
  const next = create();
  await next.initialize();
  expect(await next.context("private")).toBe("");
  expect(await next.context("other")).toContain("Short replies");
  await next.change(2, { action: "use", enabled: false });
  expect(await next.context("other")).toBe("");
  expect(
    schemas.changeMemory.safeParse({
      revision: 3,
      change: { action: "put", text: "a", scope: "project" },
    }).success,
  ).toBe(false);
});
test("memories saved as entries become one document", async () => {
  const { m, dir } = await setup();
  const entry = (text: string) => ({
    id: text,
    text,
    sources: ["1"],
    origin: "manual",
    updated: 1,
    scope: "global",
  });
  await writeFile(
    join(dir, "personalization.json"),
    JSON.stringify({
      revision: 4,
      name: "Leo",
      soul: "",
      use: true,
      automatic: true,
      approved: JSON.stringify([{ provider: "local", model: "first" }]),
      entries: [entry("Short replies"), entry("Two\nlines")],
      forgotten: [],
      cursor: 0,
      excluded: [],
    }),
  );
  const s = await m.read();
  expect(s.document).toBe("- Short replies\n- Two lines");
  // Automatic runs now also send the document, so they need consent again.
  expect(s.automatic).toBe(false);
  expect((await m.change(4, { action: "put", text: "Third" })).document).toBe(
    "- Short replies\n- Two lines\n- Third",
  );
});
test("organizing proposes a document and stores nothing until saved", async () => {
  const { m, completeSimple, models, data } = await setup();
  await m.change(0, { action: "write", base: "", text: "**Mine**" });
  completeSimple.mockRejectedValueOnce(Error());
  await expect(m.organize("**Mine**")).rejects.toThrow("MEMORY_FAILED");
  const first = await m.organize("**Mine**, edited");
  expect(first.document).toBe(
    "**Mine**, edited\n\n- Concise replies\n- Single",
  );
  expect(first.sampled).toBe(6);
  expect(JSON.stringify(completeSimple.mock.calls)).not.toMatch(
    /abandoned|password/,
  );
  const before = await m.read();
  expect(before.document).toBe("**Mine**");
  // Discarded: the same messages are read again.
  const again = await m.organize("**Mine**");
  expect(again.sampled).toBe(6);
  const saved = await m.change(before.revision, {
    action: "write",
    base: "**Mine**",
    text: again.document,
    proposal: again.id,
  });
  expect(saved.previous).toBe("**Mine**");
  // Saved: only newer messages are read, and the text is still tidied.
  expect((await m.organize(saved.document)).sampled).toBe(0);
  data.push({
    id: "later",
    prompts: [{ text: "Use tables", at: Date.now() }],
  } as SessionDigest);
  expect((await m.organize(saved.document)).sampled).toBe(1);
  models.length = 0;
  await expect(m.organize("")).rejects.toThrow("MEMORY_MODELS");
});
test("an unusable reply fails instead of losing text", async () => {
  const { m, composed } = await setup();
  for (const text of ["", "Rewritten", '{"add":["sk-abcdefghijklmnop1234"]}']) {
    composed.next = () => text;
    await expect(m.organize("Mine")).rejects.toThrow("MEMORY_FAILED");
  }
});
test("edits change only the lines they name", async () => {
  const { m, composed } = await setup();
  const document = [
    "## Work",
    "",
    "First line  ",
    "second line",
    "",
    "&nbsp;",
    "",
    "1. Uses **npm**",
    "2. Likes tests",
    "",
    "Repeats tests",
    "",
    "Last",
  ].join("\n");
  const revise = async (edits: object) => {
    composed.next = () => JSON.stringify(edits);
    return (await m.organize(document)).document;
  };
  expect(await revise({})).toBe(document);
  expect(
    await revise({
      add: ["- New one", "last"],
      update: [
        { line: 3, text: "Changed line" },
        { line: 8, text: "1. Uses **pnpm**" },
        // Headings, blank lines and unknown lines can't be edited.
        { line: 1, text: "Renamed" },
        { line: 6, text: "Filled" },
        { line: 99, text: "Nowhere" },
      ],
      merge: [
        { line: 11, into: 9 },
        { line: 13, into: 99 },
        { line: 4, into: 4 },
      ],
    }),
  ).toBe(
    [
      "## Work",
      "",
      "Changed line  ",
      "second line",
      "",
      "&nbsp;",
      "",
      "1. Uses **pnpm**",
      "2. Likes tests",
      "",
      "Last",
      "",
      "- New one",
    ].join("\n"),
  );
  // Two lines can't be merged into each other and both disappear.
  expect(
    await revise({
      merge: [
        { line: 9, into: 11 },
        { line: 11, into: 9 },
      ],
    }),
  ).toBe(document);
});
test("preferences the person removed are not found again", async () => {
  const { m, completeSimple } = await setup();
  await m.change(0, {
    action: "write",
    base: "",
    text: "- **Concise** replies",
  });
  await m.change(1, {
    action: "write",
    base: "- **Concise** replies",
    text: "Other",
  });
  await m.organize("Other");
  const input = JSON.parse(
    completeSimple.mock.lastCall![1].messages[0].content,
  );
  expect(input.facts).toEqual(["Single"]);
});
test("saving the editor keeps what was saved while it was open", async () => {
  const { m } = await setup();
  const { document: base } = await m.change(0, { action: "put", text: "One" });
  await m.change(1, { action: "put", text: "From a chat" });
  const merged = await m.change(2, { action: "write", base, text: "# Mine" });
  expect(merged.document).toBe("# Mine\n\n- From a chat");
  // Rewritten meanwhile: the typed text wins, and the other is kept aside.
  const typed = await m.change(3, { action: "write", base, text: "Typed" });
  expect(typed.document).toBe("Typed");
  expect(typed.previous).toBe("# Mine\n\n- From a chat");
  await expect(
    m.change(4, { action: "write", base: "Typed", text: "x".repeat(8001) }),
  ).rejects.toThrow("MEMORY_FULL");
  const empty = await m.change(4, {
    action: "write",
    base: "Typed",
    text: "",
  });
  expect([empty.document, empty.previous]).toEqual(["", undefined]);
});
test("automatic updates require consent and independent sources, and stop without a model", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { m, models, completeSimple, composed } = await setup(0);
  await expect(m.automate(0)).rejects.toThrow("MEMORY_CHANGED");
  await m.change(0, { action: "put", text: "Handwritten note to keep" });
  await m.change(1, { action: "automatic", enabled: true });
  vi.setSystemTime(Date.now() + 1000);
  // If the edits can't be used, the preference is still added.
  composed.next = () => "## Preferences";
  await m.automate(2);
  const saved = await m.read();
  expect(saved.document).toBe("- Handwritten note to keep\n- Concise replies");
  expect(saved.previous).toBe("- Handwritten note to keep");
  await m.automate(3);
  expect(completeSimple).toHaveBeenCalledTimes(2);
  // Another model does the same job; without one there is nothing to run.
  models.reverse();
  expect((await m.read()).automatic).toBe(true);
  const kept = models.splice(0);
  expect((await m.read()).automatic).toBe(false);
  await expect(m.automate(3)).rejects.toThrow("MEMORY_CHANGED");
  await m.checkModels();
  models.push(...kept);
  expect((await m.read()).automatic).toBe(false);
});
test("automatic updates skip close matches of what is written", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { m, completeSimple } = await setup(0);
  await m.change(0, { action: "put", text: "Concise replies only" });
  await m.change(1, { action: "automatic", enabled: true });
  vi.setSystemTime(Date.now() + 1000);
  await m.automate(2);
  expect((await m.read()).document).toBe("- Concise replies only");
  expect(completeSimple).toHaveBeenCalledTimes(1);
});
test("typed preferences may mention tokens; credentials are still refused", async () => {
  const { m } = await setup();
  const saved = await m.change(0, {
    action: "profile",
    name: "",
    soul: "请节省 token，回答简洁。Mention the password policy when relevant.",
  });
  expect(saved.soul).toContain("token");
  for (const text of [
    "password: hunter22",
    "api key = abcdefgh12345678",
    "sk-abcdefghijklmnop1234",
    "我的身份证号 110101199003071234",
  ])
    await expect(
      m.change(saved.revision, { action: "put", text }),
    ).rejects.toThrow("MEMORY_SENSITIVE");
});

test("cancelling stops organizing", async () => {
  const { m, completeSimple } = await setup();
  completeSimple.mockImplementationOnce(
    (...args: unknown[]) =>
      new Promise<never>((_, reject) =>
        (args[2] as { signal: AbortSignal }).signal.addEventListener(
          "abort",
          () => reject(Error("abort")),
        ),
      ),
  );
  const run = m.organize("");
  await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledTimes(1));
  m.cancel();
  await expect(run).rejects.toThrow("MEMORY_CANCELLED");
  expect(completeSimple).toHaveBeenCalledTimes(1);
  // The next run is not blocked by the cancelled one.
  expect((await m.organize("")).document).toContain("Concise replies");
});

// One chat a day; the model reports `replies[i]` for day i's chat.
async function daily(
  replies: string[],
  after?: (day: number, m: PersonalMemoryService) => Promise<unknown>,
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { m, data, completeSimple } = await setup();
  data.length = 0;
  await m.change(0, { action: "automatic", enabled: true });
  let clock = Date.now();
  for (const [i, text] of replies.entries()) {
    clock += 3600000;
    data.push({
      id: `day${i}`,
      prompts: [{ text: "About how I like answers", at: clock }],
    } as SessionDigest);
    clock += 86400000;
    vi.setSystemTime(clock);
    completeSimple.mockResolvedValueOnce(
      reply(JSON.stringify([{ text, refs: [1] }])),
    );
    await m.automate((await m.read()).revision);
    await after?.(i, m);
  }
  return (await m.read()).document;
}
const concise = "Prefers concise answers";
test("one-chat evidence is kept until a later chat confirms it", async () => {
  expect(await daily([concise])).toBe("");
  expect(await daily([concise, concise])).toContain(concise);
});
test("automatic evidence counts only for the same wording", async () => {
  expect(
    await daily([
      "Prefers detailed explanations with examples",
      "Prefers no detailed explanations with examples",
    ]),
  ).toBe("");
});
test("emptying memory also discards evidence collected before it", async () => {
  const seen: string[] = [];
  await daily([concise, concise, concise], async (day, m) => {
    let s = await m.read();
    if (day === 0) {
      s = await m.change(s.revision, { action: "put", text: "Temporary" });
      s = await m.change(s.revision, {
        action: "write",
        base: s.document,
        text: "",
      });
    }
    seen.push(s.document);
  });
  expect(seen.slice(0, 2)).toEqual(["", ""]);
  expect(seen[2]).toContain(concise);
});
test("typing saved in steps keeps one previous version and forgets only what was removed", async () => {
  const { m, completeSimple } = await setup();
  const steps = ["Concise replies", "Single", "Other", "Other text"];
  let s = await m.change(0, { action: "put", text: "Original" });
  for (const [i, text] of steps.entries())
    s = await m.change(s.revision, {
      action: "write",
      base: s.document,
      text,
      checkpoint: i === 0 || undefined,
    });
  expect(s.previous).toBe("- Original");
  await m.organize(s.document);
  const input = JSON.parse(
    completeSimple.mock.lastCall![1].messages[0].content,
  );
  // Passing through these words while typing doesn't rule them out.
  expect(input.facts).toEqual(["Concise replies", "Single"]);
});
test("organizing gives up on a model that does not answer", async () => {
  const { m, completeSimple } = await setup();
  const timer = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(AbortSignal.abort());
  completeSimple.mockRejectedValueOnce(Error("aborted"));
  await expect(m.organize("")).rejects.toThrow("MEMORY_TIMEOUT");
  timer.mockRestore();
  expect((await m.organize("")).document).toContain("Concise replies");
});

test("fallback saves safe preferences without retaining credentials", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { m, completeSimple, composed, dir } = await setup(0);
  await m.change(0, { action: "automatic", enabled: true });
  vi.setSystemTime(Date.now() + 1000);
  completeSimple.mockResolvedValueOnce(
    reply(
      JSON.stringify([
        { text: "口令：abc123456", refs: [1, 2] },
        { text: "口令：xyz123456", refs: [3] },
        { text: concise, refs: [1, 2] },
      ]),
    ),
  );
  composed.next = () => "";
  await m.automate(1);
  expect((await m.read()).document).toBe(`- ${concise}`);
  expect(
    await readFile(join(dir, "personalization.json"), "utf8"),
  ).not.toContain("口令");
  expect(JSON.stringify(completeSimple.mock.calls)).not.toContain("口令");
});

test("a later run without edits keeps the automatic change undoable", async () => {
  let updated: number | undefined;
  await daily([concise, concise, "Another preference"], async (day, m) => {
    const state = await m.read();
    if (day === 1) updated = state.updated;
    if (day !== 2) return;
    expect(state.lastRun).toBeGreaterThan(updated!);
    expect(state.updated).toBe(updated);
    expect(state.before).toBe("");
    const undone = await m.change(state.revision, {
      action: "write",
      base: state.document,
      text: state.before!,
    });
    expect(undone.document).toBe("");
    expect(undone.before).toBeNull();
  });
});

test("undo covers every automatic update not seen yet, and only those", async () => {
  await daily(
    [concise, concise, "Likes tables", "Likes tables"],
    async (day, m) => {
      let s = await m.read();
      if (day === 1)
        // Saved from a chat between the two updates; it is not undone.
        await m.change(s.revision, { action: "put", text: "From a chat" });
      if (day !== 3) return;
      expect(s.document).toContain(concise);
      expect(s.document).toContain("Likes tables");
      expect(s.before).toBe("- From a chat");
      s = await m.change(s.revision, { action: "seen" });
      expect(s.before).toBeNull();
      expect(s.document).toContain(concise);
    },
  );
});
test("an automatic update merged into open edits can still be undone", async () => {
  await daily([concise, concise], async (day, m) => {
    if (day !== 1) return;
    let s = await m.read();
    s = await m.change(s.revision, { action: "put", text: "From a chat" });
    // The editor was opened while memory was still empty.
    s = await m.change(s.revision, {
      action: "write",
      base: "",
      text: "Typed",
    });
    expect(s.document).toContain(concise);
    expect(s.before).toBe("Typed\n\n- From a chat");
  });
});
test("files from earlier versions keep their undo and lose unsafe candidates", async () => {
  const { m, create, dir } = await setup();
  await m.change(0, { action: "put", text: "Added automatically" });
  const file = join(dir, "personalization.json");
  const old = JSON.parse(await readFile(file, "utf8"));
  delete old.before;
  Object.assign(old, {
    previous: "",
    lastRun: old.updated,
    candidates: ["口令：abc123456", concise].map((text) => ({
      text,
      sources: ["1"],
      at: Date.now(),
    })),
  });
  await writeFile(file, JSON.stringify(old));
  const next = create();
  const s = await next.read();
  expect(s.before).toBe("");
  await next.change(s.revision, { action: "seen" });
  const saved = await readFile(file, "utf8");
  expect(saved).not.toContain("口令");
  expect(saved).toContain(concise);
  // Seen once, it stays seen after a restart.
  expect((await create().read()).before).toBeNull();
});
