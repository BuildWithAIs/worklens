import { test, expect, vi, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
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
async function setup(offset = -1000) {
  const dir = await mkdtemp(join(tmpdir(), "wl-memory-"));
  roots.push(dir);
  const models = [
    { provider: "local", model: "first" },
    { provider: "local", model: "second" },
  ];
  const completeSimple = vi.fn(async () => ({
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
  }));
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
      () => models,
      (s) => s,
      async () => data,
      () => false,
    );
    services.push(service);
    return service;
  };
  return { m: create(), create, completeSimple, models };
}
test("isolated storage, opt out, excluded chats and stale writes", async () => {
  const { m, create } = await setup();
  await m.change(0, { action: "put", text: "Short replies" });
  await expect(m.change(0, { action: "clear" })).rejects.toThrow(
    "MEMORY_CHANGED",
  );
  await expect(
    m.change(1, { action: "put", text: "password=123" }),
  ).rejects.toThrow("MEMORY_SENSITIVE");
  await m.exclude("private");
  const next = create();
  await next.initialize();
  expect(await next.context("", "private")).toBe("");
  expect(await next.context("", "other")).toContain("Short replies");
  await next.change(2, { action: "use", enabled: false });
  expect(await next.context("", "other")).toBe("");
  expect(
    schemas.changeMemory.safeParse({
      revision: 3,
      change: { action: "put", text: "a", scope: "project" },
    }).success,
  ).toBe(false);
});
test("manual review with fallback, duplicate suppression and forgetting", async () => {
  const { m, completeSimple } = await setup();
  completeSimple.mockRejectedValueOnce(Error());
  const { items } = await m.organize(7, 0);
  expect(items.map((e) => e.text)).toEqual(["Concise replies", "Single"]);
  expect(completeSimple).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(completeSimple.mock.calls)).not.toMatch(
    /abandoned|password/,
  );
  expect((await m.read()).entries).toHaveLength(0);
  await m.change(0, { action: "accept", ids: [items[0].id] });
  await m.change(1, { action: "delete", id: items[0].id });
  expect((await m.organize(7, 2)).items.map((e) => e.text)).toEqual(["Single"]);
});
test("automatic review requires consent and independent sources, remembers its cursor and pauses on model changes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { m, models, completeSimple } = await setup(0);
  await expect(m.organize(0, 0, true)).rejects.toThrow();
  await m.change(0, { action: "automatic", enabled: true });
  vi.setSystemTime(Date.now() + 1000);
  await m.organize(0, 1, true);
  expect((await m.read()).entries.map((e) => e.text)).toEqual([
    "Concise replies",
  ]);
  await m.organize(0, 2, true);
  expect(completeSimple).toHaveBeenCalledTimes(1);
  models.reverse();
  expect((await m.read()).automatic).toBe(false);
  await expect(m.organize(0, 2, true)).rejects.toThrow();
});

test("automatic suggestions cannot replace a closely matching manual preference", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { m, models } = await setup(0);
  await m.change(0, { action: "put", text: "Concise replies only" });
  await m.change(1, { action: "automatic", enabled: true });
  vi.setSystemTime(Date.now() + 1000);
  await m.organize(0, 2, true);
  expect((await m.read()).entries.map((e) => e.origin)).toEqual(["manual"]);
  models.reverse();
  await m.checkModels();
  models.reverse();
  expect((await m.read()).automatic).toBe(false);
});

test("merging is opt-in, scoped to selected originals and skips conversation history", async () => {
  const { m, completeSimple } = await setup();
  await m.change(0, { action: "put", text: "Brief responses" });
  await m.change(1, { action: "put", text: "Short replies" });
  await m.change(2, { action: "put", text: "Concise answers" });
  const { items } = await m.organize(0, 3, false, true);
  expect(items).toHaveLength(1);
  expect(items[0].replaces).toHaveLength(2);
  expect(JSON.stringify(completeSimple.mock.calls)).not.toContain(
    "Short answers please",
  );
  expect((await m.read()).entries).toHaveLength(3);
  const saved = await m.change(3, { action: "accept", ids: [items[0].id] });
  expect(saved.entries.map((e) => e.text)).toEqual([
    "Brief responses",
    "Concise replies",
  ]);
});

test("automatic review keeps one-chat evidence until a later batch confirms it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const dir = await mkdtemp(join(tmpdir(), "wl-memory-"));
  roots.push(dir);
  const data: SessionDigest[] = [];
  const completeSimple = vi.fn(async () => ({
    stopReason: "stop",
    usage: { totalTokens: 35 },
    content: [
      {
        type: "text",
        text: JSON.stringify([{ text: "Prefers concise answers", refs: [1] }]),
      },
    ],
  }));
  const m = new PersonalMemoryService(
    dir,
    { getModel: () => ({}), completeSimple } as unknown as ModelRuntime,
    () => [{ provider: "local", model: "first" }],
    (s) => s,
    async () => data,
    () => false,
  );
  services.push(m);
  await m.change(0, { action: "automatic", enabled: true });
  const start = Date.now();
  const hour = 3600000,
    day = 24 * hour;
  // One chat a day, each stating the same preference once.
  for (const [i, id] of ["mon", "tue"].entries()) {
    data.push({
      id,
      prompts: [
        { text: "Please keep answers concise", at: start + i * day + hour },
      ],
    } as SessionDigest);
    vi.setSystemTime(start + (i + 1) * day + 2 * hour);
    await m.organize(0, (await m.read()).revision, true);
  }
  expect(completeSimple).toHaveBeenCalledTimes(2);
  const saved = (await m.read()).entries;
  expect(saved.map((e) => e.text)).toEqual(["Prefers concise answers"]);
  expect(saved[0].sources).toEqual(["mon", "tue"]);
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

test("cancelling a manual organization stops it before any fallback", async () => {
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
  const run = m.organize(7, 0);
  await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledTimes(1));
  m.cancel();
  await expect(run).rejects.toThrow("MEMORY_CANCELLED");
  expect(completeSimple).toHaveBeenCalledTimes(1);
  // The next run is not blocked by the cancelled one.
  expect((await m.organize(7, 0)).items.length).toBeGreaterThan(0);
});

// One chat a day; the model reports `replies[i]` for day i's chat.
async function daily(
  replies: string[],
  after?: (day: number, m: PersonalMemoryService) => Promise<unknown>,
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  const dir = await mkdtemp(join(tmpdir(), "wl-memory-"));
  roots.push(dir);
  const data: SessionDigest[] = [];
  let call = 0;
  const completeSimple = vi.fn(async () => ({
    stopReason: "stop",
    usage: { totalTokens: 35 },
    content: [
      {
        type: "text",
        text: JSON.stringify([{ text: replies[call++], refs: [1] }]),
      },
    ],
  }));
  const m = new PersonalMemoryService(
    dir,
    { getModel: () => ({}), completeSimple } as unknown as ModelRuntime,
    () => [{ provider: "local", model: "first" }],
    (s) => s,
    async () => data,
    () => false,
  );
  services.push(m);
  await m.change(0, { action: "automatic", enabled: true });
  let clock = Date.now();
  for (const [i] of replies.entries()) {
    clock += 3600000;
    data.push({
      id: `day${i}`,
      prompts: [{ text: "About how I like answers", at: clock }],
    } as SessionDigest);
    clock += 86400000;
    vi.setSystemTime(clock);
    await m.organize(0, (await m.read()).revision, true);
    await after?.(i, m);
  }
  return (await m.read()).entries;
}

test("automatic evidence counts only for the same wording", async () => {
  expect(
    await daily([
      "Prefers detailed explanations with examples",
      "Prefers no detailed explanations with examples",
    ]),
  ).toEqual([]);
});

test("clearing memories also discards evidence collected before it", async () => {
  const saved = await daily(
    [
      "Prefers concise answers",
      "Prefers concise answers",
      "Prefers concise answers",
    ],
    async (day, m) => {
      if (day === 0)
        await m.change((await m.read()).revision, { action: "clear" });
      if (day === 1) expect((await m.read()).entries).toEqual([]);
    },
  );
  expect(saved.map((e) => e.sources)).toEqual([["day1", "day2"]]);
});
