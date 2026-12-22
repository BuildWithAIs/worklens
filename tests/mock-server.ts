import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
export async function mockServer(
  options: {
    failFirst?: number;
    failAlways?: boolean;
    /** Reported prompt size, e.g. to cross the compaction threshold. */
    promptTokens?: number;
    /** A fixed answer instead of echoing very long prompts back. */
    reply?: string | ((body: unknown) => string);
    /** Delay before each response, like a model that takes time to answer. */
    delayMs?: number;
    /** Keep issuing the requested tool until the client stops the run. */
    repeatTool?: boolean;
  } = {},
) {
  const requests: any[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    requests.push(input);
    if (options.delayMs)
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (options.failAlways || requests.length <= (options.failFirst ?? 0)) {
      response.writeHead(options.failAlways ? 400 : 503, {
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify({
          error: { message: "Fixture request failed", type: "server_error" },
        }),
      );
      return;
    }
    const messages = input.messages ?? [];
    const lastUserIndex = messages.findLastIndex((m: any) => m.role === "user");
    const raw = messages[lastUserIndex]?.content ?? "";
    const userText =
      typeof raw === "string"
        ? raw
        : raw.map((p: any) => p.text ?? "").join("");
    const toolResult = messages
      .slice(lastUserIndex)
      .find((m: any) => m.role === "tool");
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    const chunk = (delta: object, finish: string | null = null) => {
      if (!response.destroyed)
        response.write(
          `data: ${JSON.stringify({ id: "chat-" + randomUUID(), object: "chat.completion.chunk", created: 1, model: "worklens-test", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
        );
    };
    chunk({ role: "assistant" });
    if (userText.startsWith("TOOL ") && (!toolResult || options.repeatTool)) {
      const spec = JSON.parse(userText.slice(5));
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call-" + randomUUID(),
            type: "function",
            function: { name: spec.name, arguments: "" },
          },
        ],
      });
      chunk({
        tool_calls: [
          { index: 0, function: { arguments: JSON.stringify(spec.args) } },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      const answer = options.reply
        ? typeof options.reply === "string"
          ? options.reply
          : options.reply(requests.at(-1))
        : userText === "Reply with OK only."
          ? "OK"
          : `已完成：${toolResult ? toolResult.content : userText}`;
      for (const part of answer.match(/.{1,8}/gs) ?? []) {
        if (response.destroyed) break;
        chunk({ content: part });
        await new Promise((resolve) =>
          setTimeout(resolve, userText.includes("SLOW") ? 120 : 8),
        );
      }
      chunk({}, "stop");
    }
    if (!response.destroyed)
      response.write(
        `data: ${JSON.stringify({ id: "usage", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: options.promptTokens ?? 100, completion_tokens: 40, total_tokens: (options.promptTokens ?? 100) + 40, prompt_tokens_details: { cached_tokens: 20 } } })}\n\n`,
      );
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
export const fixtureModel = {
  id: "worklens-test",
  name: "本地测试模型",
  reasoning: false,
  input: ["text"] as ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32000,
  maxTokens: 1024,
};
