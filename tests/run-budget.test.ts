import { expect, test } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentService } from "../src/main/agent-service";
import { sessionWorkspace } from "../src/main/session-files";
import { mockServer, fixtureModel } from "./mock-server";

test.each([
  { promptTokens: 100, expectedRequests: 32 },
  { promptTokens: 1_200_000, expectedRequests: 1 },
])(
  "the run stops after $expectedRequests model requests at $promptTokens input tokens per request",
  async ({ promptTokens, expectedRequests }) => {
    const root = await mkdtemp(join(tmpdir(), "worklens-run-budget-"));
    const server = await mockServer({ repeatTool: true, promptTokens });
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
    const service = new AgentService(
      runtime,
      { runtime: join(root, "runtime"), sessions, userData: join(root, "app") },
      () => {},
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
        .poll(async () => (await service.open(id)).phase)
        .toBe("failed");
      const stopped = await service.open(id);
      expect(stopped.error).toContain("CHAT_RUN_BUDGET");
      expect(server.requests).toHaveLength(expectedRequests);
      expect(
        await readFile(
          join(sessionWorkspace(sessions, id), "report.md"),
          "utf8",
        ),
      ).toBe("Saved work");

      await service.send({
        requestId: randomUUID(),
        conversationId: id,
        text: "Reply with OK only.",
        selection,
      });
      await expect
        .poll(async () => (await service.open(id)).phase)
        .toBe("completed");
      expect(server.requests).toHaveLength(expectedRequests + 1);
    } finally {
      await service.shutdown();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
