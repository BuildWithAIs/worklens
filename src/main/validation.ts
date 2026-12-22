import { z } from "zod";
import { connectorSchemas } from "./connectors/ipc";
import { chatImageSourceSchema, chatImagesSchema } from "./chat-images";
import { CHAT_IMAGE_LIMITS } from "../shared/chat-images";
import { normalizeProxyUrl } from "../shared/network-proxy";
import { daysBetween, parseDay } from "../shared/date-range";

const proxySettings = z
  .object({
    mode: z.enum(["system", "custom", "off"]),
    url: z.string().max(2000).optional(),
    bypass: z.string().max(4000).optional(),
  })
  .strict()
  .refine(
    (value) => value.mode !== "custom" || !!normalizeProxyUrl(value.url ?? ""),
    {
      message: "Enter a valid HTTP or HTTPS proxy address",
      path: ["url"],
    },
  );
const id = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[a-zA-Z0-9_-]+$/);
// About ten years: the overview reads every retained session either way.
const MAX_RANGE_DAYS = 3660;
const dateRange = z
  .object({ start: z.string().max(10), end: z.string().max(10) })
  .strict()
  .refine((value) => {
    const start = parseDay(value.start);
    const end = parseDay(value.end);
    return (
      !!start &&
      !!end &&
      start <= end &&
      daysBetween(start, end) < MAX_RANGE_DAYS
    );
  }, "Enter a valid date range");
export const selection = z
  .object({
    provider: z.string().min(1).max(200),
    model: z.string().min(1).max(300),
    thinking: z.enum([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]),
  })
  .strict();
const backgroundModels = z
  .array(
    z
      .object({
        provider: z.string().min(1).max(200),
        model: z.string().min(1).max(300),
        thinking: selection.shape.thinking.optional(),
      })
      .strict(),
  )
  .max(5);
const revision = z.number().int().nonnegative();
export const schemas = {
  personal: z.undefined(),
  cancelMemory: z.undefined(),
  organizeMemory: z
    .object({
      days: z.number().int().min(0).max(3660),
      merge: z.boolean().optional(),
      revision,
    })
    .strict(),
  changeMemory: z
    .object({
      revision,
      change: z.union([
        z
          .object({
            action: z.literal("profile"),
            name: z.string().trim().max(80),
            soul: z.string().trim().max(3000),
          })
          .strict(),
        z
          .object({
            action: z.enum(["use", "automatic"]),
            enabled: z.boolean(),
          })
          .strict(),
        z
          .object({
            action: z.literal("put"),
            id: id.optional(),
            text: z.string().trim().min(1).max(400),
          })
          .strict(),
        z.object({ action: z.literal("delete"), id }).strict(),
        z.object({ action: z.literal("clear") }).strict(),
        z
          .object({
            action: z.literal("accept"),
            ids: z.array(id).min(1).max(12),
          })
          .strict(),
      ]),
    })
    .strict(),
  mcpSave: z.object({ config: z.string().max(256000) }).strict(),
  mcpTest: z
    .object({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) })
    .strict(),
  mcpLogin: z
    .object({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), loginId: id })
    .strict(),
  mcpLogout: z
    .object({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/) })
    .strict(),
  jevConsentReply: z
    .object({
      conversationId: id,
      requestId: z.uuid(),
      allow: z.boolean(),
      autoAllow: z.boolean().optional(),
    })
    .strict()
    .refine(
      (input) => !input.autoAllow || input.allow,
      "Automatic approval requires Allow",
    ),
  jevConsentReset: z
    .object({ conversationId: id, blocked: z.boolean() })
    .strict(),
  chatImage: z
    .object({
      conversationId: id,
      messageId: id,
      index: z.number().int().min(0).max(1000),
      variant: z.enum(["thumbnail", "original"]).optional(),
    })
    .strict(),
  prepareChatImage: z.object({ image: chatImageSourceSchema }).strict(),
  recoveryImages: z.object({ runId: id }).strict(),
  recoverMessageEdit: z.object({ runId: id, expectedBranchId: id }).strict(),
  conversationFile: z
    .object({
      id,
      path: z.string().min(1).max(4096),
      action: z.enum(["inspect", "preview", "open", "reveal", "chrome"]),
    })
    .strict(),
  htmlFileAction: z
    .object({
      id,
      path: z.string().min(1).max(4096).optional(),
      code: z
        .string()
        .min(1)
        .max(2 * 1024 * 1024)
        .optional(),
      action: z.enum(["chrome", "reveal"]),
    })
    .strict()
    .refine(
      (value) => (value.path !== undefined) !== (value.code !== undefined),
    ),

  previewHtml: z.object({ id, path: z.string().min(1).max(4096) }).strict(),
  ...connectorSchemas,
  artifact: z
    .object({
      id: z.string().uuid(),
      action: z.enum(["inspect", "open", "show", "saveAs"]),
    })
    .strict(),
  refreshModels: z.object({ provider: z.string().min(1).max(200) }).strict(),
  bootstrap: z.undefined(),
  providers: z.undefined(),
  proxyDetect: z.object({ shell: z.boolean().optional() }).strict(),
  proxyTest: proxySettings,
  proxyStatus: z.object({}).strict(),
  modelSelection: z
    .object({
      provider: z.string().min(1).max(200),
      seen: z.array(z.string().min(1).max(400)).max(10000).optional(),
      reviewed: z.array(z.string().min(1).max(400)).max(10000),
      selected: z.array(z.string().min(1).max(400)).max(10000),
    })
    .strict(),
  dismissRecovery: z.object({ runId: id }).strict(),
  settings: z
    .object({
      theme: z.enum(["light", "dark", "system"]).optional(),
      codemodeEnabled: z.boolean().optional(),
      proxy: proxySettings.optional(),
      backgroundEffect: z
        .enum([
          "none",
          "surface",
          "fluid",
          "aurora",
          "silk",
          "caustics",
          "nebula",
        ])
        .optional(),
      backgroundIntensity: z
        .object({
          surface: z.number().int().min(0).max(100).optional(),
          fluid: z.number().int().min(0).max(100).optional(),
          aurora: z.number().int().min(0).max(100).optional(),
          silk: z.number().int().min(0).max(100).optional(),
          caustics: z.number().int().min(0).max(100).optional(),
          nebula: z.number().int().min(0).max(100).optional(),
        })
        .strict()
        .optional(),
      backgroundTone: z
        .enum(["violet", "electric", "ice", "sunset", "neon"])
        .optional(),
      riskAccepted: z.boolean().optional(),
      backgroundModels: backgroundModels.optional(),
      reportSummary: z
        .object({
          enabled: z.boolean(),
          models: backgroundModels,
        })
        .strict()
        .optional(),
      defaults: selection.optional(),
      hiddenModels: z.array(z.string().min(1).max(400)).max(2000).optional(),
      lastConversation: id.optional(),
      pinnedConversationIds: z.array(id).max(2000).optional(),
      disabledSkills: z.array(z.string().min(1).max(200)).max(2000).optional(),
      disabledSkillIds: z
        .array(z.string().regex(/^[a-f0-9]{64}$/))
        .max(2000)
        .optional(),
    })
    .strict(),
  login: z
    .object({
      provider: z.string().min(1).max(200),
      type: z.enum(["api_key", "oauth"]),
      loginId: id,
    })
    .strict(),
  authReply: z
    .object({ loginId: id, promptId: id, value: z.string().max(20000) })
    .strict(),
  authCancel: z.object({ loginId: id }).strict(),
  logout: z.object({ provider: z.string().min(1).max(200) }).strict(),
  azure: z
    .object({
      baseUrl: z.string().max(2000),
      resource: z.string().max(200),
      apiVersion: z.string().max(100),
      deployments: z.string().max(20000),
    })
    .strict(),
  test: selection,
  clearConnection: z.object({ provider: z.string().min(1).max(200) }).strict(),
  open: z.object({ id }).strict(),
  view: z.object({ id }).strict(),
  rename: z.object({ id, title: z.string().trim().min(1).max(120) }).strict(),
  searchConversations: z.object({ query: z.string().max(200) }).strict(),
  prepareSearch: z.object({}).strict(),
  cancelSearch: z.object({ warmUp: z.boolean() }).strict(),
  delete: z.object({ id }).strict(),
  reportSummary: z
    .object({
      start: z.string().max(10),
      end: z.string().max(10),
      language: z.enum(["en", "zh"]),
    })
    .strict()
    .refine(
      (value) =>
        dateRange.safeParse({ start: value.start, end: value.end }).success,
      "Enter a valid date range",
    ),
  generateReportSummary: z
    .object({
      start: z.string().max(10),
      end: z.string().max(10),
      language: z.enum(["en", "zh"]),
    })
    .strict()
    .refine(
      (value) =>
        dateRange.safeParse({ start: value.start, end: value.end }).success,
      "Enter a valid date range",
    ),
  overview: z
    .object({
      start: z.string().max(10),
      end: z.string().max(10),
      previous: dateRange.optional(),
      weekStart: z.number().int().min(0).max(6),
    })
    .strict()
    .refine(
      (value) =>
        dateRange.safeParse({ start: value.start, end: value.end }).success,
      "Enter a valid date range",
    ),
  send: z
    .object({
      conversationId: id.optional(),
      withoutMemory: z.boolean().optional(),
      requestId: id,
      text: z.string().max(100000),
      images: chatImagesSchema.optional(),
      selection,
    })
    .strict()
    .refine(
      (value) => value.text.trim().length > 0 || !!value.images?.length,
      "消息不能为空",
    ),
  editMessage: z
    .object({
      conversationId: id,
      requestId: id,
      messageId: id,
      expectedBranchId: id,
      text: z.string().max(100000),
      images: z
        .array(
          z.union([
            z
              .object({ existingIndex: z.number().int().min(0).max(1000) })
              .strict(),
            chatImagesSchema.element,
          ]),
        )
        .max(CHAT_IMAGE_LIMITS.count),
      selection,
    })
    .strict()
    .refine(
      (value) => value.text.trim().length > 0 || value.images.length > 0,
      "消息不能为空",
    ),
  selectMessageVersion: z
    .object({
      conversationId: id,
      messageId: id,
      targetId: id,
      expectedBranchId: id,
    })
    .strict(),
  cancel: z.object({ conversationId: id, runId: id }).strict(),
  model: z.object({ id, selection }).strict(),
  external: z.object({ url: z.string().url().max(10000) }).strict(),
  showPath: z
    .object({
      which: z.enum(["root", "runtime", "sessions", "userData", "skills"]),
    })
    .strict(),
  skillsList: z.undefined(),
  skillsRefresh: z.undefined(),
  skillsToggle: z
    .object({ id: z.string().regex(/^[a-f0-9]{64}$/), enabled: z.boolean() })
    .strict(),
  skillsReveal: z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
};
export function externalUrl(value: string) {
  const url = new URL(value);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("只允许打开 HTTP 或 HTTPS 网页链接");
  return url.href;
}
