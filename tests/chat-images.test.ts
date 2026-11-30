import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentService } from "../src/main/agent-service";
import {
  preparedImageName,
  validateChatImages,
  validateImageContent,
} from "../src/main/chat-images";
import { schemas } from "../src/main/validation";
import { CHAT_IMAGE_LIMITS, type ChatImage } from "../src/shared/chat-images";
import type { ChatEvent, Selection } from "../src/shared/contracts";
import { fixtureModel, mockServer } from "./mock-server";
import { pngHeader, syntheticGif, syntheticPng } from "./image-fixtures";
import * as imageProcessing from "../src/main/image-processing";

const image: ChatImage = {
  name: "screenshot.png",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGNoCX0HRwzEcQDdEhxxGEJJKQAAAABJRU5ErkJggg==",
};
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("main-process decoding rejects a truncated image with a valid PNG signature", async () => {
  const forged = {
    ...image,
    data: Buffer.from(image.data, "base64").subarray(0, 16).toString("base64"),
  };
  expect(validateChatImages([forged])).toHaveLength(1);
  await expect(validateImageContent([forged])).rejects.toThrow(
    "CHAT_IMAGE_INVALID",
  );
});
async function setup(vision = true, failAlways = false) {
  const root = await mkdtemp(join(tmpdir(), "worklens-images-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const paths = {
    runtime: join(root, "runtime"),
    sessions: join(root, "sessions"),
    userData: join(root, "app"),
  };
  const server = await mockServer({ failAlways });
  cleanups.push(server.close);
  const runtime = await ModelRuntime.create({
    modelsPath: null,
    authPath: join(root, "auth.json"),
    allowModelNetwork: false,
  });
  runtime.registerProvider("worklens-test", {
    api: "openai-completions",
    baseUrl: server.url,
    apiKey: "fixture",
    models: [{ ...fixtureModel, input: vision ? ["text", "image"] : ["text"] }],
  });
  await runtime.refresh({ allowNetwork: false });
  const events: ChatEvent[] = [];
  const service = new AgentService(
    runtime,
    paths,
    (event) => events.push(event),
    (text) => text,
  );
  await service.initialize();
  cleanups.push(() => service.shutdown());
  const selection: Selection = {
    provider: "worklens-test",
    model: fixtureModel.id,
    thinking: "off",
  };
  return { service, paths, runtime, selection, server, events };
}

test("large attachments are reduced in main before they enter a draft", async () => {
  const { service } = await setup();
  // A long screenshot within 20 MiB but above the stored 25 MP limit.
  const source = syntheticPng(14786, 3390);
  const prepared = await service.prepareChatImage({
    image: {
      name: "long.png",
      mimeType: "image/png",
      data: source.toString("base64"),
    },
  });
  expect(prepared.resized).toEqual({ width: 2000, height: 459 });
  expect(prepared.image.name).toBe("long.png");
  expect(validateChatImages([prepared.image])).toHaveLength(1);
  expect(prepared.image.data.length).toBeLessThan(
    CHAT_IMAGE_LIMITS.encodedImage,
  );
  expect(prepared.preview).toMatch(/^data:image\/png;base64,/);
  const small = await service.prepareChatImage({ image });
  expect(small.image).toEqual(image);
  expect(small.resized).toBeUndefined();
  await expect(
    service.prepareChatImage({ image: { ...image, data: `${image.data}\n` } }),
  ).rejects.toThrow("CHAT_IMAGE_INVALID");
});

test("attachment sources use the source size limit and keep a matching extension", () => {
  const data = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4);
  const parse = (bytes: number) =>
    schemas.prepareChatImage.safeParse({
      image: { ...image, data: data(bytes) },
    }).success;
  expect(parse(CHAT_IMAGE_LIMITS.sourceBytes)).toBe(true);
  expect(parse(CHAT_IMAGE_LIMITS.sourceBytes + 3)).toBe(false);
  expect(preparedImageName("photo.webp", "image/png")).toBe("photo.png");
  expect(preparedImageName("photo.PNG", "image/jpeg")).toBe("photo.jpg");
  expect(preparedImageName("photo.jpeg", "image/jpeg")).toBe("photo.jpeg");
  expect(preparedImageName("photo.png", "image/png")).toBe("photo.png");
  expect(preparedImageName("clipboard", "image/png")).toBe("clipboard");
});

test.each([
  ["gif", syntheticGif(true), "only the first frame"],
  ["png", pngHeader(10001, 10000), "larger than 100 megapixels"],
] as const)(
  "actual read of a synthetic %s completes and allows a later text-only turn",
  async (extension, bytes, note) => {
    const { service, paths, selection, server, events } = await setup();
    const path = join(paths.runtime, `synthetic-media.${extension}`);
    await writeFile(path, bytes);
    const first = await service.send({
      requestId: randomUUID(),
      text: "TOOL " + JSON.stringify({ name: "read", args: { path } }),
      selection,
    });
    await expect
      .poll(() =>
        events.some(
          (event) => event.type === "run_end" && event.runId === first.runId,
        ),
      )
      .toBe(true);
    expect((await service.open(first.id)).phase).toBe("completed");
    expect(server.requests).toHaveLength(2);
    expect(JSON.stringify(server.requests[1])).toContain(note);
    const next = await service.send({
      requestId: randomUUID(),
      conversationId: first.id,
      text: "Continue the task.",
      selection,
    });
    await expect
      .poll(() =>
        events.some(
          (event) => event.type === "run_end" && event.runId === next.runId,
        ),
      )
      .toBe(true);
    expect((await service.open(first.id)).phase).toBe("completed");
    expect(server.requests).toHaveLength(3);
    expect(JSON.stringify(server.requests[2])).toContain(note);
    expect(await readFile(path)).toEqual(bytes);
  },
);

test("image contract allows image-only messages and rejects forged, oversized and empty payloads", () => {
  const selection = { provider: "test", model: "test", thinking: "off" };
  expect(
    schemas.send.safeParse({
      text: "",
      images: [image],
      selection,
      requestId: "test",
    }).success,
  ).toBe(true);
  expect(
    schemas.send.safeParse({
      text: " ",
      images: [],
      selection,
      requestId: "test",
    }).success,
  ).toBe(false);
  expect(() =>
    validateChatImages([{ ...image, mimeType: "image/jpeg" }]),
  ).toThrow("CHAT_IMAGE_INVALID");
  expect(() =>
    validateChatImages([{ ...image, data: image.data + "garbage" }]),
  ).toThrow("CHAT_IMAGE_INVALID");
  expect(() =>
    validateChatImages(Array(CHAT_IMAGE_LIMITS.count + 1).fill(image)),
  ).toThrow("CHAT_IMAGE_LIMITS");
  const bytes = Buffer.alloc(CHAT_IMAGE_LIMITS.perImage);
  Buffer.from(image.data, "base64").copy(bytes);
  expect(() =>
    validateChatImages(
      Array(
        Math.floor(CHAT_IMAGE_LIMITS.total / CHAT_IMAGE_LIMITS.perImage) + 1,
      ).fill({ ...image, data: bytes.toString("base64") }),
    ),
  ).toThrow("CHAT_IMAGE_TOTAL");
  expect(() =>
    validateChatImages([
      {
        ...image,
        data: Buffer.concat([bytes, Buffer.alloc(3)]).toString("base64"),
      },
    ]),
  ).toThrow();
  expect(
    schemas.chatImage.safeParse({
      conversationId: "../../secret",
      messageId: "x",
      index: 0,
    }).success,
  ).toBe(false);
});

test("Pi receives multiple image blocks; events stay small; images survive restart and are removed on deletion", async () => {
  const { service, selection, server, events, paths, runtime } = await setup();
  const request = {
    requestId: randomUUID(),
    text: "",
    images: [image, { ...image, name: "second.png" }],
    selection,
  };
  const view = await service.send(request);
  expect((await service.send(request)).id).toBe(view.id);
  await expect
    .poll(() => events.some((event) => event.type === "run_end"))
    .toBe(true);
  expect(server.requests).toHaveLength(1);
  const user = server.requests[0].messages.find(
    (message: any) => message.role === "user",
  );
  expect(
    user.content
      .filter((part: any) => part.type === "image_url")
      .map((part: any) => part.image_url.url),
  ).toEqual([0, 1].map(() => `data:image/png;base64,${image.data}`));
  expect(JSON.stringify(events)).not.toContain(image.data);
  const opened = await service.open(view.id);
  expect(opened.title).toBe(image.name);
  const refs = opened.messages.find(
    (message) => message.role === "user",
  )!.images!;
  expect(refs.map((ref) => ref.name)).toEqual([image.name, "second.png"]);
  expect(await service.chatImage({ conversationId: view.id, ...refs[0] })).toBe(
    `data:image/png;base64,${image.data}`,
  );
  await expect(
    service.chatImage({
      conversationId: view.id,
      messageId: refs[0].messageId,
      index: 0,
    }),
  ).rejects.toThrow("CHAT_IMAGE_MISSING");
  await service.shutdown();
  const restored = new AgentService(
    runtime,
    paths,
    () => {},
    (text) => text,
  );
  cleanups.push(() => restored.shutdown());
  await restored.initialize();
  expect(
    (await restored.open(view.id)).messages.find(
      (message) => message.role === "user",
    )!.images,
  ).toEqual(refs);
  expect(
    await restored.chatImage({ conversationId: view.id, ...refs[1] }),
  ).toContain(image.data);
  await restored.delete(view.id);
  await expect(
    restored.chatImage({ conversationId: view.id, ...refs[0] }),
  ).rejects.toThrow();
  expect(
    (await readdir(paths.sessions)).filter((file) => file.endsWith(".jsonl")),
  ).toHaveLength(0);
});

test.each([false, true])(
  "model image preparation fails before accepting a prompt (reopened conversation: %s)",
  async (existing) => {
    const setupResult = await setup();
    const { selection, server, paths, events, runtime } = setupResult;
    let { service } = setupResult;
    let conversationId: string | undefined;
    if (existing) {
      const first = await service.send({
        requestId: randomUUID(),
        text: "First",
        images: [image],
        selection,
      });
      conversationId = first.id;
      await expect
        .poll(() => events.some((event) => event.type === "run_end"))
        .toBe(true);
      await expect
        .poll(() =>
          readdir(join(paths.userData, "runs")).then((files) => files.length),
        )
        .toBe(0);
      // A loaded conversation can reuse its previous validated variants.
      // Reopen to exercise a cold preflight against the saved history.
      await service.shutdown();
      const restored = new AgentService(
        runtime,
        paths,
        (event) => events.push(event),
        (text) => text,
      );
      cleanups.push(() => restored.shutdown());
      await restored.initialize();
      service = restored;
    }
    const before = conversationId
      ? await service.open(conversationId)
      : undefined;
    events.length = 0;
    const process = vi
      .spyOn(imageProcessing, "processChatImage")
      .mockRejectedValue(new Error("CHAT_IMAGE_PROCESSING"));
    await expect(
      service.send({
        conversationId,
        requestId: randomUUID(),
        text: "Keep my draft",
        images: existing ? [] : [image],
        selection,
      }),
    ).rejects.toThrow("CHAT_IMAGE_PROCESSING");
    expect(process).toHaveBeenCalledWith(
      expect.objectContaining({ data: image.data }),
      expect.objectContaining({ maxWidth: 2000 }),
      undefined,
    );
    expect(server.requests).toHaveLength(existing ? 1 : 0);
    expect(events).toHaveLength(0);
    expect(await readdir(join(paths.userData, "runs"))).toHaveLength(0);
    if (conversationId)
      expect(await service.open(conversationId)).toEqual(before);
    else
      expect(
        (await readdir(paths.sessions)).filter((name) =>
          name.endsWith(".jsonl"),
        ),
      ).toHaveLength(0);
  },
);

test("text-only models reject images before accepting or creating a recovery record", async () => {
  const { service, selection, server, paths } = await setup(false);
  await expect(
    service.send({
      requestId: randomUUID(),
      text: "look",
      images: [image],
      selection,
    }),
  ).rejects.toThrow("CHAT_IMAGE_MODEL");
  expect(server.requests).toHaveLength(0);
  expect(await readdir(join(paths.userData, "runs"))).toHaveLength(0);
});

test.each([false, true])(
  "preflight auth failure preserves the current prompt for restart (images: %s)",
  async (withImages) => {
    const { service, selection, server, events, paths, runtime } =
      await setup();
    const text = "Keep this request";
    const images = withImages ? [image] : [];
    // Use the same input twice so a previously persisted user message cannot
    // accidentally be accepted as evidence that the failed turn was saved.
    const first = await service.send({
      requestId: randomUUID(),
      text,
      images,
      selection,
    });
    await expect
      .poll(() =>
        events.some(
          (event) => event.type === "run_end" && event.runId === first.runId,
        ),
      )
      .toBe(true);
    const markerPath = (runId: string) =>
      join(paths.userData, "runs", `${runId}.pending.json`);
    await expect
      .poll(() =>
        readFile(markerPath(first.runId!), "utf8").then(
          () => true,
          () => false,
        ),
      )
      .toBe(false);

    // Keep availability intact and fail Pi's real, later authentication check.
    // AgentSession.prompt itself is not mocked.
    vi.spyOn(runtime, "hasConfiguredAuth").mockReturnValue(false);
    vi.spyOn(runtime, "checkAuth").mockResolvedValue(undefined);
    const failed = await service.send({
      conversationId: first.id,
      requestId: randomUUID(),
      text,
      images,
      selection,
    });
    await expect
      .poll(() =>
        events.some(
          (event) => event.type === "run_end" && event.runId === failed.runId,
        ),
      )
      .toBe(true);
    const view = await service.open(first.id);
    expect(view.phase).toBe("failed");
    expect(view.error).toContain("No API key found");
    expect(
      view.messages.filter((message) => message.role === "user"),
    ).toHaveLength(1);
    expect(server.requests).toHaveLength(1);
    await expect
      .poll(() =>
        readFile(markerPath(failed.runId!), "utf8").then(
          (value) => JSON.parse(value),
          () => undefined,
        ),
      )
      .toMatchObject({ text, images, phase: "failed" });

    vi.restoreAllMocks();
    await service.shutdown();
    const restored = new AgentService(
      runtime,
      paths,
      () => {},
      (value) => value,
    );
    cleanups.push(() => restored.shutdown());
    await restored.initialize();
    expect(restored.recoveries).toEqual([
      expect.objectContaining({
        runId: failed.runId,
        conversationId: first.id,
        text,
        selection,
        imageCount: images.length,
      }),
    ]);
    expect(await restored.recoveryImages(failed.runId!)).toEqual(images);
    expect(server.requests).toHaveLength(1);
    // A later successful turn must only clean up its own recovery record.
    const next = await restored.send({
      conversationId: first.id,
      requestId: randomUUID(),
      text: "Continue",
      selection,
    });
    await expect
      .poll(() => restored.open(first.id).then((current) => current.phase))
      .toBe("completed");
    await expect
      .poll(() =>
        readFile(markerPath(next.runId!), "utf8").then(
          () => true,
          () => false,
        ),
      )
      .toBe(false);
    expect(
      JSON.parse(await readFile(markerPath(failed.runId!), "utf8")).images,
    ).toEqual(images);
  },
);

test("provider failure after persisting the prompt releases its recovery record", async () => {
  const { service, selection, events, paths } = await setup(true, true);
  const sent = await service.send({
    requestId: randomUUID(),
    text: "Keep the image in history",
    images: [image],
    selection,
  });
  await expect
    .poll(
      () =>
        events.some(
          (event) => event.type === "run_end" && event.runId === sent.runId,
        ),
      { timeout: 25000 },
    )
    .toBe(true);
  const view = await service.open(sent.id);
  expect(view.phase).toBe("failed");
  const user = view.messages.find((message) => message.role === "user")!;
  expect(user.text).toBe("Keep the image in history");
  expect(
    await service.chatImage({ conversationId: sent.id, ...user.images![0] }),
  ).toBe(`data:image/png;base64,${image.data}`);
  await expect
    .poll(() =>
      readFile(
        join(paths.userData, "runs", `${sent.runId}.pending.json`),
        "utf8",
      ).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false);
});

test("unflushed first input journals image bytes but exposes only a count; recovery is read on demand", async () => {
  const { service, selection, server, paths, runtime } = await setup();
  const view = await service.send({
    requestId: randomUUID(),
    text: "SLOW " + "waiting ".repeat(50),
    images: [image],
    selection,
  });
  await expect.poll(() => server.requests.length).toBe(1);
  const path = join(paths.userData, "runs", `${view.runId}.pending.json`);
  const marker = JSON.parse(await readFile(path, "utf8"));
  expect(marker.images).toEqual([image]);
  // Reopen the journal while the first assistant message is still unflushed.
  const restored = new AgentService(
    runtime,
    paths,
    () => {},
    (text) => text,
  );
  cleanups.push(() => restored.shutdown());
  await restored.initialize();
  expect(restored.recoveries[0].imageCount).toBe(1);
  expect(JSON.stringify(restored.recoveries)).not.toContain(image.data);
  expect(await restored.recoveryImages(view.runId!)).toEqual([image]);
  await service.cancel(view.id, view.runId!);
  // A retained recovery marker is removed with its owning conversation.
  await writeFile(path, JSON.stringify(marker));
  await restored.delete(view.id);
  expect(restored.recoveries).toHaveLength(0);
  await expect(readFile(path)).rejects.toThrow();
});

test("later requests budget retained image turns while history keeps the originals", async () => {
  const { service, selection, server, events } = await setup();
  const original = {
    name: "synthetic-noise.png",
    mimeType: "image/png" as const,
    data: syntheticPng(800, 800, true).toString("base64"),
  };
  expect(original.data.length * 8).toBeGreaterThan(20_000_000);
  const first = await service.send({
    requestId: randomUUID(),
    text: "First group",
    images: Array(4).fill(original),
    selection,
  });
  await expect
    .poll(
      () =>
        events.some(
          (event) => event.type === "run_end" && event.runId === first.runId,
        ),
      { timeout: 15000 },
    )
    .toBe(true);
  const second = await service.send({
    conversationId: first.id,
    requestId: randomUUID(),
    text: "Second group",
    images: Array(4).fill(original),
    selection,
  });
  await expect
    .poll(
      () =>
        events.some(
          (event) => event.type === "run_end" && event.runId === second.runId,
        ),
      { timeout: 15000 },
    )
    .toBe(true);
  expect(server.requests).toHaveLength(2);
  const imageUrls = server.requests[1].messages.flatMap((message: any) =>
    Array.isArray(message.content)
      ? message.content
          .filter((part: any) => part.type === "image_url")
          .map((part: any) => part.image_url.url)
      : [],
  );
  expect(imageUrls).toHaveLength(8);
  expect(Buffer.byteLength(JSON.stringify(server.requests[1]))).toBeLessThan(
    20_000_000,
  );
  expect(
    imageUrls.every((url: string) => url.length < original.data.length),
  ).toBe(true);
  const reopened = await service.open(first.id);
  const ref = reopened.messages.find((message) => message.role === "user")!
    .images![0];
  expect(
    await service.chatImage({
      conversationId: first.id,
      ...ref,
      variant: "original",
    }),
  ).toBe(`data:image/png;base64,${original.data}`);
  const thumbnail = await service.chatImage({
    conversationId: first.id,
    ...ref,
    variant: "thumbnail",
  });
  expect(thumbnail.length).toBeLessThan(128 * 1024 + 40);
});
