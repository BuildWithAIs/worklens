import type { Agent } from "@earendil-works/pi-agent-core";
import type { Context, Model, Api, ImageContent } from "@earendil-works/pi-ai";
import { CHAT_IMAGE_LIMITS } from "../shared/chat-images";
import { processChatImage, type DecodedImage } from "./image-processing";
import type { RunBudget } from "./run-budget";

// Reasons shown to the model when a tool image cannot be included. Keep them
// plain: the model may repeat them to the user.
const toolImageErrors = new Map([
  ["CHAT_IMAGE_INVALID", "unsupported or corrupt image"],
  [
    "CHAT_IMAGE_SIZE",
    `file larger than ${CHAT_IMAGE_LIMITS.sourceBytes / 1024 / 1024} MiB`,
  ],
  [
    "CHAT_IMAGE_DIMENSIONS",
    `larger than ${CHAT_IMAGE_LIMITS.sourcePixels / 1_000_000} megapixels`,
  ],
  [
    "CHAT_IMAGE_REQUEST",
    "could not be reduced to fit this model's request size",
  ],
  ["CHAT_IMAGE_PROCESSING", "image processing failed"],
  ["CHAT_IMAGE_TIMEOUT", "image processing timed out"],
  ["CHAT_IMAGE_BUSY", "image processing was busy"],
]);
const omittedToolImage = (reason: string) => ({
  type: "text" as const,
  text: `[Image omitted: ${reason}.] WorkLens could not include this tool image in the model request. The original tool result is retained. Tell the user which material could not be inspected, and do not claim to have analyzed this image.`,
});

const omittedHistoryImage = {
  type: "text" as const,
  text: "[Older tool image omitted from this request. The original tool result is retained.]",
};

export const TOOL_IMAGE_BATCH = 8;
export const TOOL_IMAGE_HIGH_WATER = 16;

type ImageVariant = Pick<DecodedImage, "data" | "mimeType" | "firstFrameOnly">;

export class ImageRequestState {
  omittedThrough?: string;
  userImages?: {
    policy: string;
    source: ImageContent[];
    variants: ImageVariant[];
    requiresFullBudget: boolean;
  };
}

export function imageRequestLimits(
  model: Pick<Model<Api>, "api" | "provider">,
) {
  // Decimal byte budgets, with headroom for provider-specific envelopes.
  // https://platform.claude.com/docs/en/build-with-claude/vision
  // https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Message.html
  // Unknown/compatible endpoints use the conservative partner budget.
  const directClaude =
    model.api === "anthropic-messages" && model.provider === "anthropic";
  const bedrock = model.api === "bedrock-converse-stream";
  return {
    encodedImage: directClaude ? 9_500_000 : 4_500_000,
    request: directClaude ? 30_000_000 : 20_000_000,
    count: bedrock ? 20 : 100,
    edge: 2000,
  };
}

export async function prepareImageContext<T extends Context>(
  context: T,
  model: Model<Api>,
  signal?: AbortSignal,
  state = new ImageRequestState(),
  rememberCutoff = (key: string) => {
    state.omittedThrough = key;
  },
): Promise<T> {
  if (!model.input.includes("image")) return context;
  signal?.throwIfAborted();
  const limits = imageRequestLimits(model);
  const imageBudget = Math.floor(limits.request * 0.75);
  const source: ImageContent[] = [];
  const tools: {
    key: string;
    original: ImageContent;
    variant?: ImageVariant;
    failure?: string;
  }[] = [];
  for (const message of context.messages) {
    if (
      (message.role !== "user" && message.role !== "toolResult") ||
      !Array.isArray(message.content)
    )
      continue;
    for (const [index, part] of message.content.entries()) {
      if (part.type !== "image") continue;
      if (message.role === "user") source.push(part);
      else
        tools.push({
          key: JSON.stringify([message.toolCallId, message.timestamp, index]),
          original: part,
        });
    }
  }
  if (!source.length && !tools.length) return context;
  if (source.length > limits.count) throw new Error("CHAT_IMAGE_REQUEST");

  const decoderBatch = Symbol();
  const encode = (image: ImageContent, maxBytes: number, allowGif = false) =>
    processChatImage(
      image,
      {
        maxWidth: limits.edge,
        maxHeight: limits.edge,
        maxBytes,
        sourceBytes: CHAT_IMAGE_LIMITS.sourceBytes,
        sourcePixels: CHAT_IMAGE_LIMITS.sourcePixels,
        allowGif,
        decoderBatch,
      },
      signal,
    );

  // Reuse the final user variants for tool turns and matching preflight. Keeping
  // both passes in the decoder LRU can evict every image on every request.
  const policy = JSON.stringify([
    limits.edge,
    limits.encodedImage,
    imageBudget,
  ]);
  const cachedUsers = state.userImages;
  let users: NonNullable<ImageRequestState["userImages"]>;
  if (
    !cachedUsers ||
    cachedUsers.policy !== policy ||
    cachedUsers.source.length !== source.length ||
    !source.every(
      (part, i) =>
        part.mimeType === cachedUsers.source[i].mimeType &&
        part.data === cachedUsers.source[i].data,
    )
  ) {
    const variants: ImageVariant[] = [];
    let bytes = 0;
    for (const part of source) {
      const variant = await encode(part, limits.encodedImage);
      variants.push(variant);
      bytes += variant.data.length;
      if (bytes > imageBudget) break;
    }
    const requiresFullBudget = bytes > imageBudget;
    if (requiresFullBudget) {
      const cap = Math.min(
        limits.encodedImage,
        Math.floor(imageBudget / source.length),
      );
      for (const [index, part] of source.entries()) {
        const variant = variants[index];
        if (!variant || variant.data.length >= cap)
          variants[index] = await encode(part, cap);
      }
    }
    users = { source, policy, variants, requiresFullBudget };
    state.userImages = users;
  } else users = cachedUsers;

  // A cutoff applies only while that image is in the projected branch.
  const carriedDrop =
    tools.findIndex((tool) => tool.key === state.omittedThrough) + 1;
  const batchDrop =
    Math.max(
      0,
      Math.ceil((tools.length - TOOL_IMAGE_HIGH_WATER) / TOOL_IMAGE_BATCH),
    ) * TOOL_IMAGE_BATCH;
  let dropCount = users.requiresFullBudget
    ? tools.length
    : Math.max(
        carriedDrop,
        batchDrop,
        source.length + tools.length - limits.count,
      );
  let totalBytes = users.variants.reduce(
    (sum, part) => sum + part.data.length,
    0,
  );
  for (const tool of tools.slice(dropCount)) {
    try {
      tool.variant = await encode(tool.original, limits.encodedImage, true);
      totalBytes += tool.variant.data.length;
    } catch (error) {
      signal?.throwIfAborted();
      const reason =
        error instanceof Error ? toolImageErrors.get(error.message) : undefined;
      if (!reason) throw error;
      tool.failure = reason;
    }
  }
  if (totalBytes > imageBudget) {
    const targetBytes = Math.floor(imageBudget * 0.75);
    while (dropCount < tools.length && totalBytes > targetBytes)
      totalBytes -= tools[dropCount++].variant?.data.length ?? 0;
  }

  let userIndex = 0;
  let toolIndex = 0;
  const messages = context.messages.map((message) => {
    if (
      (message.role !== "user" && message.role !== "toolResult") ||
      !Array.isArray(message.content)
    )
      return message;
    const content = message.content.flatMap<
      ImageContent | { type: "text"; text: string }
    >((part) => {
      if (part.type !== "image") return [part];
      if (message.role === "user") {
        const variant = users.variants[userIndex++];
        return [{ ...part, data: variant.data, mimeType: variant.mimeType }];
      }
      const index = toolIndex++;
      if (index < dropCount) return [omittedHistoryImage];
      const { variant, failure } = tools[index];
      if (!variant)
        return [omittedToolImage(failure ?? "image processing failed")];
      const image = { ...part, data: variant.data, mimeType: variant.mimeType };
      return variant.firstFrameOnly
        ? [
            image,
            {
              type: "text",
              text: "WorkLens image processing: only the first frame of this animated GIF is included. Later frames were not inspected. Tell the user about this limitation, and do not claim to have analyzed the animation or anything that happens after the first frame.",
            },
          ]
        : [image];
    });
    return { ...message, content };
  });
  signal?.throwIfAborted();
  if (dropCount) rememberCutoff(tools[dropCount - 1].key);
  return { ...context, messages };
}

export function assertImageRequestSize(payload: unknown, model: Model<Api>) {
  // Bedrock's SDK base64-encodes byte arrays during wire serialization.
  const json = JSON.stringify(payload, (_key, value) =>
    value instanceof Uint8Array
      ? Buffer.from(value).toString("base64")
      : value?.type === "Buffer" && Array.isArray(value.data)
        ? Buffer.from(value.data).toString("base64")
        : value,
  );
  if (Buffer.byteLength(json ?? "", "utf8") > imageRequestLimits(model).request)
    throw new Error("CHAT_IMAGE_REQUEST");
}

export function installImageRequestGuard(
  agent: Agent,
  state = new ImageRequestState(),
  currentBudget?: () => RunBudget | undefined,
  saveCutoff?: (cutoff: string) => void,
) {
  const stream = agent.streamFunction;
  agent.streamFunction = async (model, context, options) => {
    const budget = currentBudget?.();
    budget?.check();
    let cutoff: string | undefined;
    const prepared = await prepareImageContext(
      context,
      model,
      options?.signal,
      state,
      (key) => {
        cutoff = key;
      },
    );
    const recordUsage = budget?.start(prepared.messages);
    const response = await stream(model, prepared, {
      ...options,
      // Let Pi retry at the session layer so those attempts pass this budget.
      ...(budget && { maxRetries: 0 }),
      onPayload: async (payload, currentModel) => {
        const finalPayload =
          (await options?.onPayload?.(payload, currentModel)) ?? payload;
        assertImageRequestSize(finalPayload, currentModel);
        if (cutoff && cutoff !== state.omittedThrough) {
          state.omittedThrough = cutoff;
          saveCutoff?.(cutoff);
        }
        return finalPayload;
      },
    });
    if (recordUsage)
      void response.result().then(
        (message) => recordUsage(message.usage),
        () => {},
      );
    return response;
  };
}
