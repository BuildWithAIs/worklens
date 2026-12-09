import { describe, expect, test } from "vitest";
import type { Message, Usage } from "@earendil-works/pi-ai";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { RunBudget } from "../src/main/run-budget";
import { parseRunBudgetError } from "../src/shared/run-budget-error";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentService } from "../src/main/agent-service";
import { sessionWorkspace } from "../src/main/session-files";
import { mockServer, fixtureModel } from "./mock-server";

test.each([
  { promptTokens: 100, expectedRequests: 96 },
  { promptTokens: 65_000, expectedRequests: 96 },
  {
    promptTokens: 57_300,
    expectedRequests: 96,
    statusSubstring: "500",
    retryOnFollowUp: true,
  },
  { promptTokens: 1_200_000, expectedRequests: 6 },
  { promptTokens: 1_429_200, expectedRequests: 5, statusSubstring: "429" },
  { promptTokens: 1_503_100, expectedRequests: 5, statusSubstring: "503" },
])(
  "the run stops without retrying after $expectedRequests requests at $promptTokens input tokens per request",
  async ({
    promptTokens,
    expectedRequests,
    statusSubstring,
    retryOnFollowUp,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "worklens-run-budget-"));
    const serverOptions = { repeatTool: true, promptTokens, failFirst: 0 };
    const server = await mockServer(serverOptions);
    const runtime = await ModelRuntime.create({
      modelsPath: null,
      authPath: join(root, "auth.json"),
      allowModelNetwork: false,
    });
    runtime.registerProvider("worklens-test", {
      api: "openai-completions",
      baseUrl: server.url,
      apiKey: "fixture",
      models: [{ ...fixtureModel, contextWindow: 3_000_000 }],
    });
    await runtime.refresh({ allowNetwork: false });
    const sessions = join(root, "sessions");
    const retryStatuses = new Set<string>();
    const service = new AgentService(
      runtime,
      { runtime: join(root, "runtime"), sessions, userData: join(root, "app") },
      ({ view }) => {
        if (view.phase === "retrying" && view.statusDetail)
          retryStatuses.add(view.statusDetail);
      },
      (text) => text,
    );
    try {
      await service.initialize();
      const selection = {
        provider: "worklens-test",
        model: fixtureModel.id,
        thinking: "off" as const,
      };
      const { id } = await service.send({
        requestId: randomUUID(),
        text:
          "TOOL " +
          JSON.stringify({
            name: "write",
            args: { path: "report.md", content: "Saved work" },
          }),
        selection,
      });
      await expect
        .poll(async () =>
          retryStatuses.size ? "retrying" : (await service.open(id)).phase,
        )
        .toMatch(/^(failed|retrying)$/);
      expect(retryStatuses.size).toBe(0);
      const stopped = await service.open(id);
      expect(stopped.error).toContain("CHAT_RUN_BUDGET");
      if (statusSubstring) expect(stopped.error).toContain(statusSubstring);
      expect(parseRunBudgetError(stopped.error ?? "")).toMatchObject({
        reason: expectedRequests === 96 ? "requests" : "projected_input_tokens",
        requests: expectedRequests,
        requestLimit: 96,
        inputTokenLimit: 8_000_000,
      });
      expect(server.requests).toHaveLength(expectedRequests);
      const transcripts = (await readdir(sessions, { recursive: true })).filter(
        (file) => file.endsWith(".jsonl"),
      );
      expect(transcripts).toHaveLength(1);
      const transcript = await readFile(join(sessions, transcripts[0]), "utf8");
      expect(transcript).not.toContain('"type":"context_edit"');
      expect(
        await readFile(
          join(sessionWorkspace(sessions, id), "report.md"),
          "utf8",
        ),
      ).toBe("Saved work");

      if (retryOnFollowUp) serverOptions.failFirst = expectedRequests + 1;
      await service.send({
        requestId: randomUUID(),
        conversationId: id,
        text: "Reply with OK only.",
        selection,
      });
      await expect
        .poll(async () => (await service.open(id)).phase)
        .toBe("completed");
      expect(retryStatuses.size).toBe(retryOnFollowUp ? 1 : 0);
      expect(server.requests).toHaveLength(
        expectedRequests + (retryOnFollowUp ? 2 : 1),
      );
    } finally {
      await service.shutdown();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

const messages: Message[] = [
  { role: "user", content: "A small request", timestamp: 0 },
];

function usage(input: number, cacheRead = 0, cacheWrite = 0): Usage {
  return {
    input,
    output: 0,
    cacheRead,
    cacheWrite,
    totalTokens: input + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function budgetError(action: () => unknown) {
  try {
    action();
    throw new Error("Expected budget exhaustion");
  } catch (error) {
    const parsed = parseRunBudgetError(String(error));
    expect(parsed).toBeDefined();
    return parsed!;
  }
}

describe("RunBudget boundaries", () => {
  test("permits 96 requests and reports the limit before request 97", () => {
    const budget = new RunBudget();
    for (let i = 0; i < 96; i++) budget.start(messages)(usage(1));
    expect(budgetError(() => budget.start(messages))).toEqual({
      reason: "requests",
      requests: 96,
      requestLimit: 96,
      inputTokens: 96,
      inputTokenLimit: 8_000_000,
      nextInputTokens: 0,
    });
  });

  test("still stops at the default cumulative ceiling before making another request", () => {
    const budget = new RunBudget();
    for (let i = 0; i < 80; i++) budget.start(messages)(usage(100_000));
    expect(budgetError(() => budget.start(messages))).toEqual({
      reason: "input_tokens",
      requests: 80,
      requestLimit: 96,
      inputTokens: 8_000_000,
      inputTokenLimit: 8_000_000,
      nextInputTokens: 0,
    });
  });

  test.each([usage(40), usage(5, 10, 25)])(
    "stops at reported input usage, including cache tokens: %j",
    (reported) => {
      const budget = new RunBudget({ requests: 96, inputTokens: 40 });
      budget.start(messages)(reported);
      expect(budgetError(() => budget.check())).toMatchObject({
        reason: "input_tokens",
        requests: 1,
        inputTokens: 40,
        inputTokenLimit: 40,
        nextInputTokens: 0,
      });
    },
  );

  test("preserves numeric error details for fractional provider usage", () => {
    const budget = new RunBudget({ requests: 96, inputTokens: 40 });
    budget.start(messages)(usage(20.25, 10.25, 9.25));
    expect(budgetError(() => budget.check())).toMatchObject({
      reason: "input_tokens",
      inputTokens: 40,
    });
  });

  test.each([usage(Infinity), usage(5, NaN), usage(20, -4)])(
    "retains the estimate when reported usage is invalid: %j",
    (reported) => {
      const estimate = estimateTokens(messages[0]);
      const budget = new RunBudget({ requests: 96, inputTokens: estimate });
      budget.start(messages)(reported);
      expect(budgetError(() => budget.check())).toMatchObject({
        reason: "input_tokens",
        inputTokens: estimate,
      });
    },
  );

  test("reports a projected overrun without charging a rejected request", () => {
    const budget = new RunBudget({ requests: 96, inputTokens: 10_000 });
    budget.start(messages)(usage(6000));
    const expected = {
      reason: "projected_input_tokens",
      requests: 1,
      inputTokens: 6000,
      nextInputTokens: 6000,
    };
    expect(budgetError(() => budget.start(messages))).toMatchObject(expected);
    expect(budgetError(() => budget.start(messages))).toMatchObject(expected);
  });

  test("admits an estimate exactly equal to the remaining token budget", () => {
    const estimate = estimateTokens(messages[0]);
    const budget = new RunBudget({ requests: 96, inputTokens: estimate });
    expect(() => budget.start(messages)).not.toThrow();
    expect(budgetError(() => budget.check()).reason).toBe("input_tokens");
  });

  test.each([
    "CHAT_RUN_BUDGET",
    "CHAT_RUN_BUDGET {invalid}",
    "CHAT_RUN_BUDGET []",
    'CHAT_RUN_BUDGET {"reason":"other"}',
    'CHAT_RUN_BUDGET {"reason":"requests","requests":-1}',
    'CHAT_RUN_BUDGET {"reason":"requests","requests":96,"requestLimit":0,"inputTokens":100,"inputTokenLimit":8000000,"nextInputTokens":0}',
    'CHAT_RUN_BUDGET {"reason":"requests","requests":"96","requestLimit":96,"inputTokens":100,"inputTokenLimit":8000000,"nextInputTokens":0}',
    'CHAT_RUN_BUDGET {"reason":"projected_input_tokens","requests":12,"requestLimit":96,"inputTokens":7999900,"inputTokenLimit":8000000,"nextInputTokens":0}',
  ])("does not invent usage from legacy or malformed details: %s", (text) => {
    expect(parseRunBudgetError(text)).toBeUndefined();
  });
});
