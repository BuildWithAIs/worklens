import { afterEach, expect, test, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Context, Model, Api } from "@earendil-works/pi-ai";
import { Agent } from "@earendil-works/pi-agent-core";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareImageContext,
  assertImageRequestSize,
  installImageRequestGuard,
  imageRequestLimits,
  ImageRequestState,
  TOOL_IMAGE_BATCH,
  TOOL_IMAGE_HIGH_WATER,
} from "../src/main/image-requests";
import * as imageProcessing from "../src/main/image-processing";
import { imageDimensions } from "../src/shared/image-dimensions";
import { validateChatImages } from "../src/main/chat-images";
import { pngHeader, syntheticGif, syntheticPng } from "./image-fixtures";
import { fixtureModel } from "./mock-server";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const model = (api: Api): Model<Api> => ({
  ...fixtureModel,
  provider: "worklens-test",
  api,
  baseUrl: "http://127.0.0.1:1",
  input: ["text", "image"],
});
const picture = (data: Buffer) => ({
  type: "image" as const,
  mimeType: "image/png",
  data: data.toString("base64"),
});
const user = (images: ReturnType<typeof picture>[]) => ({
  role: "user" as const,
  content: images,
  timestamp: 1,
});

const toolImage = (
  data: Buffer,
  mimeType: string,
): Context["messages"][number] => ({
  role: "toolResult",
  toolCallId: "synthetic-image-call",
  toolName: "read",
  content: [
    { type: "text", text: "Synthetic file read result" },
    { type: "image", data: data.toString("base64"), mimeType },
  ],
  isError: false,
  timestamp: 1,
});

test.each([false, true])(
  "tool GIF survives this request and a later text turn without mutating history (animated: %s)",
  async (animated) => {
    const context: Context = {
      messages: [toolImage(syntheticGif(animated), "image/gif")],
    };
    const before = JSON.stringify(context);
    const prepared = await prepareImageContext(
      context,
      model("anthropic-messages"),
    );
    const content = prepared.messages[0].content as {
      type: string;
      mimeType?: string;
      text?: string;
    }[];
    expect(content.find((part) => part.type === "image")?.mimeType).toBe(
      "image/png",
    );
    expect(
      content.some((part) => part.text?.includes("only the first frame")),
    ).toBe(animated);
    expect(JSON.stringify(context)).toBe(before);
    context.messages.push({
      role: "user",
      content: [{ type: "text", text: "Continue the task." }],
      timestamp: 2,
    });
    await expect(
      prepareImageContext(context, model("bedrock-converse-stream")),
    ).resolves.toBeDefined();
    expect(JSON.stringify(context.messages[0])).toBe(
      JSON.stringify(JSON.parse(before).messages[0]),
    );
  },
);

test.each([
  ["image/gif", Buffer.from("GIF89a"), "unsupported or corrupt image"],
  ["image/png", pngHeader(10001, 10000), "larger than 100 megapixels"],
  ["image/bmp", Buffer.from("BM"), "unsupported or corrupt image"],
] as const)(
  "unreadable %s tool image becomes an explicit omission while other content remains usable",
  async (mimeType, bytes, reason) => {
    const context: Context = {
      messages: [
        toolImage(bytes, mimeType),
        user([picture(syntheticPng(8, 6))]),
      ],
    };
    const before = JSON.stringify(context);
    const prepared = await prepareImageContext(
      context,
      model("anthropic-messages"),
    );
    const content = prepared.messages[0].content as {
      type: string;
      text?: string;
    }[];
    expect(content[0].text).toBe("Synthetic file read result");
    expect(content.some((part) => part.type === "image")).toBe(false);
    expect(content[1].text).toContain(`[Image omitted: ${reason}.]`);
    expect(content[1].text).not.toContain("CHAT_IMAGE_");
    expect(content[1].text).toContain("Tell the user");
    expect(prepared.messages[1].content).toEqual(context.messages[1].content);
    expect(JSON.stringify(context)).toBe(before);
    context.messages.push({
      role: "user",
      content: [{ type: "text", text: "Continue." }],
      timestamp: 3,
    });
    await expect(
      prepareImageContext(context, model("anthropic-messages")),
    ).resolves.toBeDefined();
  },
);

test("tool-image recovery preserves cancellation and user-image validation", async () => {
  const controller = new AbortController();
  controller.abort(new Error("synthetic cancellation"));
  await expect(
    prepareImageContext(
      { messages: [toolImage(syntheticGif(), "image/gif")] },
      model("anthropic-messages"),
      controller.signal,
    ),
  ).rejects.toThrow("synthetic cancellation");
  await expect(
    prepareImageContext(
      { messages: [user([picture(Buffer.from("invalid pixels"))])] },
      model("anthropic-messages"),
    ),
  ).rejects.toThrow("CHAT_IMAGE_INVALID");
  const context: Context = {
    messages: [toolImage(syntheticGif(), "image/gif")],
  };
  await expect(
    prepareImageContext(context, {
      ...model("anthropic-messages"),
      input: ["text"],
    }),
  ).resolves.toBe(context);
});

test("provider preparation resizes encoded-size and long-edge violations without changing stored originals", async () => {
  const image = picture(syntheticPng(1280, 1280, true));
  expect(
    validateChatImages(
      [{ ...image, type: undefined, name: "synthetic.png" }].map(
        ({ type: _type, ...rest }) => rest,
      ),
    ),
  ).toHaveLength(1);
  expect(image.data.length).toBeGreaterThan(5 * 1024 * 1024);
  const context = {
    messages: [user([image, picture(syntheticPng(100, 9000))])],
  };
  const before = JSON.stringify(context);
  const prepared = await prepareImageContext(
    context,
    model("bedrock-converse-stream"),
  );
  const content = prepared.messages[0]
    .content as (typeof context.messages)[0]["content"];
  for (const item of content) {
    expect(item.data.length).toBeLessThan(4_500_000);
    const size = imageDimensions(Buffer.from(item.data, "base64"));
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(2000);
  }
  expect(JSON.stringify(context)).toBe(before);
});

test("large tool images are resized and oversized ones are omitted instead of blocking the session", async () => {
  const context: Context = {
    messages: [
      {
        role: "toolResult",
        toolCallId: "synthetic-call",
        toolName: "read",
        content: [
          picture(syntheticPng(14786, 3390)),
          picture(pngHeader(10001, 10000)),
        ],
        isError: false,
        timestamp: 1,
      },
    ],
  };
  const prepared = await prepareImageContext(
    context,
    model("openai-responses"),
  );
  const [resized, omitted] = (
    prepared.messages[0] as (typeof context.messages)[0] & { content: any[] }
  ).content;
  expect(imageDimensions(Buffer.from(resized.data, "base64"))).toEqual({
    width: 2000,
    height: 459,
  });
  expect(omitted.type).toBe("text");
  expect(omitted.text).toContain(
    "[Image omitted: larger than 100 megapixels.]",
  );
  await expect(
    prepareImageContext(
      { messages: [user([picture(pngHeader(10001, 10000))])] },
      model("openai-responses"),
    ),
  ).rejects.toThrow("CHAT_IMAGE_DIMENSIONS");
});

test("oversized conversations omit tool images first and keep total image bytes within budget", async () => {
  const large = picture(syntheticPng(800, 800, true));
  const oversizedContext: Context = {
    messages: [
      user(Array(8).fill(large)),
      user(Array(8).fill(large)),
      {
        role: "toolResult",
        toolCallId: "synthetic-call",
        toolName: "read",
        content: Array(8).fill(large),
        isError: false,
        timestamp: 2,
      },
    ],
  };
  const prepared = await prepareImageContext(
    oversizedContext,
    model("anthropic-messages"),
  );
  expect(prepared.messages).toHaveLength(3);
  let totalImageBytes = 0;
  for (const message of prepared.messages)
    for (const part of message.content) {
      if (typeof part !== "string" && part.type === "image")
        totalImageBytes += part.data.length;
    }
  expect(totalImageBytes).toBeLessThanOrEqual(20_000_000 * 0.75);
  // Tool images are omitted before user images are downscaled to fit the budget.
  const omittedTools = prepared.messages[2].content as {
    type: string;
    text?: string;
  }[];
  expect(omittedTools.every((part) => part.type === "text")).toBe(true);
  expect(omittedTools[0].text).toContain("Older tool image omitted");
  expect(prepared.messages[0].content).toHaveLength(8);
  expect(prepared.messages[1].content).toHaveLength(8);

  // Bedrock accepts 20 images: when bytes fit, the four oldest tool images are omitted.
  const small = picture(syntheticPng(32, 32));
  const bedrock = await prepareImageContext(
    {
      messages: [
        user(Array(8).fill(small)),
        user(Array(8).fill(small)),
        {
          role: "toolResult",
          toolCallId: "synthetic-call",
          toolName: "read",
          content: Array(8).fill(small),
          isError: false,
          timestamp: 2,
        },
      ],
    },
    model("bedrock-converse-stream"),
  );
  const toolContent = bedrock.messages[2].content as {
    type: string;
    text?: string;
    data?: string;
  }[];
  expect(toolContent.map((part) => part.type)).toEqual([
    ...Array(4).fill("text"),
    ...Array(4).fill("image"),
  ]);
  expect(toolContent[0].text).toContain("Older tool image omitted");
  expect(bedrock.messages[0].content).toHaveLength(8);
  expect(bedrock.messages[1].content).toHaveLength(8);
});

test("appending new images keeps earlier encoded images byte-identical for KV cache stability", async () => {
  const early = picture(syntheticPng(600, 600, true));
  const crop = picture(syntheticPng(120, 120, true));
  const targetModel = model("openai-completions");
  const baseMessages: Context["messages"] = [
    user([early]),
    ...Array.from({ length: 4 }, (_, i) => ({
      role: "toolResult" as const,
      toolCallId: `crop-${i}`,
      toolName: "read",
      content: [crop],
      isError: false,
      timestamp: i + 2,
    })),
  ];
  const firstPass = await prepareImageContext(
    { messages: baseMessages },
    targetModel,
  );
  const firstEncoded = (firstPass.messages[0].content as any[])[0];

  // Appending additional tool images within the retention window must not
  // re-encode or change the format of the earliest image in the prompt prefix.
  const laterMessages: Context["messages"] = [
    ...baseMessages,
    ...Array.from({ length: 8 }, (_, i) => ({
      role: "toolResult" as const,
      toolCallId: `crop-extra-${i}`,
      toolName: "read",
      content: [crop],
      isError: false,
      timestamp: i + 10,
    })),
  ];
  const secondPass = await prepareImageContext(
    { messages: laterMessages },
    targetModel,
  );
  const secondEncoded = (secondPass.messages[0].content as any[])[0];
  expect(secondEncoded.mimeType).toBe(firstEncoded.mimeType);
  expect(secondEncoded.data).toBe(firstEncoded.data);
});

test("tool images are evicted in stateless batches so the prefix stays stable between cleanups", async () => {
  const thumb = picture(syntheticPng(16, 16));
  const targetModel = model("openai-completions");
  const makeToolMessages = (n: number): Context["messages"] =>
    Array.from({ length: n }, (_, i) => ({
      role: "toolResult" as const,
      toolCallId: `t-${i}`,
      toolName: "read",
      content: [thumb],
      isError: false,
      timestamp: i + 1,
    }));

  // Up to TOOL_IMAGE_HIGH_WATER (16), all tool images are retained.
  const atHighWater = await prepareImageContext(
    { messages: makeToolMessages(TOOL_IMAGE_HIGH_WATER) },
    targetModel,
  );
  expect(
    atHighWater.messages.every((m) => (m.content as any[])[0].type === "image"),
  ).toBe(true);

  // At HIGH_WATER + 1 (17), one batch (8) is omitted from the oldest end.
  const justOver = await prepareImageContext(
    { messages: makeToolMessages(TOOL_IMAGE_HIGH_WATER + 1) },
    targetModel,
  );
  const justOverTypes = justOver.messages.map(
    (m) => (m.content as any[])[0].type,
  );
  expect(justOverTypes.slice(0, TOOL_IMAGE_BATCH)).toEqual(
    Array(TOOL_IMAGE_BATCH).fill("text"),
  );
  expect(justOverTypes.slice(TOOL_IMAGE_BATCH)).toEqual(
    Array(TOOL_IMAGE_HIGH_WATER + 1 - TOOL_IMAGE_BATCH).fill("image"),
  );

  // Adding more images within the same batch window (up to HIGH_WATER + BATCH)
  // keeps the exact same prefix (same 8 omitted, same retained bytes).
  const laterInBatch = await prepareImageContext(
    { messages: makeToolMessages(TOOL_IMAGE_HIGH_WATER + TOOL_IMAGE_BATCH) },
    targetModel,
  );
  expect(laterInBatch.messages.slice(0, TOOL_IMAGE_HIGH_WATER + 1)).toEqual(
    justOver.messages,
  );

  // One more image triggers the next batch eviction (16 omitted).
  const nextBatch = await prepareImageContext(
    {
      messages: makeToolMessages(TOOL_IMAGE_HIGH_WATER + TOOL_IMAGE_BATCH + 1),
    },
    targetModel,
  );
  const nextBatchTypes = nextBatch.messages.map(
    (m) => (m.content as any[])[0].type,
  );
  expect(nextBatchTypes.slice(0, TOOL_IMAGE_BATCH * 2)).toEqual(
    Array(TOOL_IMAGE_BATCH * 2).fill("text"),
  );
  expect(nextBatchTypes.slice(TOOL_IMAGE_BATCH * 2)).toEqual(
    Array(TOOL_IMAGE_HIGH_WATER + 1 - TOOL_IMAGE_BATCH).fill("image"),
  );
});

test("a byte-limit cutoff survives a later count eviction and a restored branch", async () => {
  const small = picture(syntheticPng(300, 300, true));
  const large = picture(syntheticPng(650, 650, true));
  const tiny = picture(syntheticPng(16, 16));
  const messages: Context["messages"] = [
    ...Array(8).fill(small),
    ...Array(8).fill(large),
    tiny,
    large,
  ].map((part, index) => ({
    role: "toolResult",
    toolCallId: `crop-${index}`,
    toolName: "read",
    content: [part],
    isError: false,
    timestamp: index + 1,
  }));
  const active = new ImageRequestState();
  const target = model("openai-completions");
  const first = await prepareImageContext(
    { messages: messages.slice(0, 16) },
    target,
    undefined,
    active,
  );
  expect(
    first.messages
      .slice(0, 10)
      .every((m) => Array.isArray(m.content) && m.content[0].type === "text"),
  ).toBe(true);
  const reopened = new ImageRequestState();
  reopened.omittedThrough = active.omittedThrough;
  const second = await prepareImageContext(
    { messages: messages.slice(0, 17) },
    target,
    undefined,
    reopened,
  );
  expect(second.messages.slice(0, 16)).toEqual(first.messages);
  const third = await prepareImageContext(
    { messages },
    target,
    undefined,
    reopened,
  );
  expect(third.messages.slice(0, 17)).toEqual(second.messages);
});

test("Bedrock keeps the same prefix when the reason for count eviction changes", async () => {
  const thumb = picture(syntheticPng(16, 16));
  const messages: Context["messages"] = [
    user([thumb, thumb, thumb, thumb]),
    ...Array.from({ length: 18 }, (_, index) => ({
      role: "toolResult" as const,
      toolCallId: `crop-${index}`,
      toolName: "read",
      content: [thumb],
      isError: false,
      timestamp: index + 2,
    })),
  ];
  const target = model("bedrock-converse-stream");
  const state = new ImageRequestState();
  const first = await prepareImageContext(
    { messages: messages.slice(0, -1) },
    target,
    undefined,
    state,
  );
  const second = await prepareImageContext(
    { messages },
    target,
    undefined,
    state,
  );
  expect(second.messages.slice(0, -1)).toEqual(first.messages);
});

test("follow-up turns reuse the final variants of large user images", async () => {
  const images = Array.from({ length: 8 }, () =>
    picture(syntheticPng(1000, 1000, true)),
  );
  const context = { messages: [user(images)] };
  const state = new ImageRequestState();
  const target = model("openai-completions");
  const decode = vi.spyOn(imageProcessing, "processChatImage");
  try {
    const first = await prepareImageContext(context, target, undefined, state);
    expect(decode).toHaveBeenCalled();
    expect(
      first.messages[0].content.every(
        (part, i) => part.data !== images[i].data,
      ),
    ).toBe(true);
    decode.mockClear();
    const second = await prepareImageContext(
      {
        messages: [
          ...context.messages,
          { role: "user", content: "Continue", timestamp: 2 },
        ],
      },
      target,
      undefined,
      state,
    );
    expect(second.messages[0]).toEqual(first.messages[0]);
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

test("user images over the count limit still block the request", async () => {
  const image = picture(syntheticPng(8, 6));
  await expect(
    prepareImageContext(
      {
        messages: [
          user(Array(12).fill(image)),
          user(Array(9).fill(image)),
          {
            role: "toolResult",
            toolCallId: "synthetic-call",
            toolName: "read",
            content: [image],
            isError: false,
            timestamp: 2,
          },
        ],
      },
      model("bedrock-converse-stream"),
    ),
  ).rejects.toThrow("CHAT_IMAGE_REQUEST");
});

test("final payload guard includes system text and binary image encoding", () => {
  const chosen = model("bedrock-converse-stream");
  expect(() =>
    assertImageRequestSize(
      { messages: [{ image: { bytes: new Uint8Array(4_000_000) } }] },
      chosen,
    ),
  ).not.toThrow();
  expect(() =>
    assertImageRequestSize({ system: "x".repeat(20_000_001) }, chosen),
  ).toThrow("CHAT_IMAGE_REQUEST");
});

for (const api of ["anthropic-messages", "bedrock-converse-stream"] as const)
  test(`${api} actual Pi payload contains the processed image`, async () => {
    const root = await mkdtemp(join(tmpdir(), "worklens-image-request-"));
    roots.push(root);
    const runtime = await ModelRuntime.create({
      modelsPath: null,
      authPath: join(root, "auth.json"),
      allowModelNetwork: false,
    });
    runtime.registerProvider("worklens-test", {
      api,
      baseUrl: "http://127.0.0.1:1",
      apiKey: "fixture",
      models: [{ ...fixtureModel, input: ["text", "image"] }],
    });
    await runtime.refresh({ allowNetwork: false });
    const chosen = runtime.getModel("worklens-test", fixtureModel.id)!;
    let captured: any;
    const agent = new Agent({
      initialState: { model: chosen },
      streamFn: (current, context, options) =>
        runtime.streamSimple(current, context, {
          ...options,
          apiKey: "fixture",
          maxRetries: 0,
        }),
      onPayload: (payload) => {
        captured = payload;
        throw new Error("LOCAL_PAYLOAD_CAPTURE");
      },
    });
    installImageRequestGuard(agent);
    await agent.prompt(user([picture(syntheticPng(100, 9000))]));
    expect(captured).toBeDefined();
    const block = captured.messages[0].content.find(
      (item: any) => item.image || item.type === "image",
    );
    const bytes =
      api === "anthropic-messages"
        ? Buffer.from(block.source.data, "base64")
        : Buffer.from(block.image.source.bytes);
    expect(imageDimensions(bytes).height).toBeLessThanOrEqual(2000);
    expect(bytes.toString("base64").length).toBeLessThan(
      imageRequestLimits(chosen).encodedImage,
    );
  });
