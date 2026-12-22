import type {
  ChatImage,
  ChatImageRef,
  EditedChatImage,
  PreparedChatImage,
} from "./chat-images";

export type Thinking =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";
export type Phase =
  | "idle"
  | "generating"
  | "tool"
  | "compacting"
  | "retrying"
  | "stopping"
  | "completed"
  | "cancelled"
  | "failed";
export interface Selection {
  provider: string;
  model: string;
  thinking: Thinking;
}
export type UsageDataStatus = "complete" | "partial" | "unavailable";
export type CostSource =
  | "provider"
  | "pi-estimate"
  | "calculated"
  | "mixed"
  | "unknown";
export interface CostUsage {
  status: UsageDataStatus;
  usd?: number;
  source: CostSource;
}
export interface TokenUsage {
  status: UsageDataStatus;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  total?: number;
  cost: CostUsage;
}
export interface GlobalUsage {
  status: UsageDataStatus;
  totalTokens?: number;
  scope: "retained-local-sessions";
  sessionCount: number;
  readableSessionCount: number;
  unavailableSessionCount: number;
  /** Monotonic within this main-process lifetime; never a billing ledger ID. */
  revision: number;
}
/** What occupies the context window, one segment per kind in prompt order. */
export interface ContextSegment {
  /** Stable across updates, so a segment animates as it grows or shrinks. */
  id: string;
  kind: "system" | "tools" | "summary" | "messages" | "toolResults";
  tokens: number;
}
export interface ContextUsage {
  status: UsageDataStatus;
  tokens?: number;
  contextWindow?: number;
  percent?: number;
  /** Approximate composition. Scaled to `tokens` when it is known; otherwise
   * (for example right after compaction) an estimate that `tokens` omits. */
  segments?: ContextSegment[];
  /** Context size at which automatic compaction runs. */
  compactAt?: number;
}
export interface RunUsage extends TokenUsage {
  runId: string;
  state: "active" | "completed" | "cancelled" | "failed" | "incomplete";
  selection?: Selection;
  startedAt?: string;
  endedAt?: string;
  elapsedMs?: number;
}
export interface UsageSnapshot {
  run?: RunUsage;
  conversation: TokenUsage;
  context?: ContextUsage;
  /** Approximate saving from cache reads versus uncached input prices. */
  cacheSavingsUsd?: number;
}
export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  reasoning: boolean;
  image: boolean;
  contextWindow: number;
  levels: Thinking[];
  available: boolean;
}
export interface ProviderInfo {
  id: string;
  name: string;
  configured: boolean;
  credentialType?: "api_key" | "oauth";
  credentialHint?: string;
  credentialError?: string;
  methods: { type: "api_key" | "oauth"; name: string; interactive: boolean }[];
  models: ModelInfo[];
  connection?: { ok: boolean; message: string; checkedAt: string };
}
export type BackgroundEffectName =
  | "surface"
  | "fluid"
  | "aurora"
  | "silk"
  | "caustics"
  | "nebula";
/** The longest memory document, in characters. Chats receive all of it. */
export const MEMORY_LIMIT = 8000;
/** A rewritten memory document, stored only once the person saves it. */
export interface MemoryProposal {
  id: string;
  document: string;
  /** Chats read for it. */
  sampled: number;
  tokens: number;
}
export interface Personalization {
  revision: number;
  name: string;
  soul: string;
  use: boolean;
  automatic: boolean;
  /** Everything WorkLens remembers, as Markdown. */
  document: string;
  updated?: number;
  /** The document without automatic updates not seen yet, if there are any. */
  before?: string | null;
  /** The document before its last change, to show what an update did. */
  previous?: string;
  lastRun?: number;
  failed?: boolean;
  tokens?: number;
}
export type MemoryChange =
  | { action: "profile"; name: string; soul: string }
  | { action: "use" | "automatic"; enabled: boolean }
  /** Automatic updates have been shown. */
  | { action: "seen" }
  /** Adds one memory to the end of the document. */
  | { action: "put"; text: string }
  /** Saves the editor. `base` is the document it was opened with. */
  | {
      action: "write";
      base: string;
      text: string;
      proposal?: string;
      /** Keeps the stored document as the previous version. */
      checkpoint?: boolean;
    };
export interface Settings {
  backgroundModels?: ReportSummaryModel[];
  version: 1;
  theme: "light" | "dark" | "system";
  backgroundEffect?: "none" | BackgroundEffectName;
  backgroundIntensity?: Partial<Record<BackgroundEffectName, number>>;
  backgroundTone?: "violet" | "electric" | "ice" | "sunset" | "neon";
  riskAccepted: boolean;
  defaults?: Selection;
  hiddenModels?: string[];
  modelCatalogs?: Record<
    string,
    { known: string[]; new: string[]; discoveredAt?: Record<string, number> }
  >;
  lastConversation?: string;
  pinnedConversationIds?: string[];
  /** Legacy names, migrated by SkillsService when matching files are found. */
  disabledSkills?: string[];
  disabledSkillIds?: string[];
  codemodeEnabled?: boolean;
  /** Missing means "system": follow the operating system's proxy settings. */
  proxy?: ProxySettings;
  /** Optional AI summaries in the usage report; models are tried in order. */
  reportSummary?: { enabled: boolean; models: ReportSummaryModel[] };
  [key: string]: unknown;
}
/** The one model that Insights and Memory use. Older settings list more. */
export const backgroundModel = (settings: Settings) =>
  (settings.backgroundModels ?? settings.reportSummary?.models ?? [])[0] as
    | ReportSummaryModel
    | undefined;
export interface ProxySettings {
  mode: "system" | "custom" | "off";
  /** Custom HTTP or HTTPS proxy origin, e.g. http://127.0.0.1:7890. */
  url?: string;
  /** Comma-separated hosts and CIDRs; main-process requests also match resolved IPs. */
  bypass?: string;
}
export interface ProxyDetection {
  /** System proxy for public HTTPS requests, when it is an HTTP(S) proxy. */
  system?: string;
  /** A system proxy WorkLens cannot use yet, such as SOCKS. */
  unsupported?: string;
  /** HTTP(S)_PROXY from the launch or login-shell environment. */
  environment?: string;
}
/** Transport failures observed this session; no request details cross IPC. */
export interface NetworkStatus {
  revision: number;
  proxy: boolean;
  bypass: boolean;
}
export interface SkillInfo {
  id: string;
  /** Same-name skills use built-in-first precedence, even if the winner is disabled. */
  shadowedBy?: "builtin" | "local";
  name: string;
  description: string;
  /** First sentence of the description, for list rows. */
  summary: string;
  path: string;
  source: "builtin" | "local";
  enabled: boolean;
  disableModelInvocation: boolean;
}
export interface SkillsSnapshot {
  builtin: SkillInfo[];
  /** ~/.agents/skills on this machine, shared with other agent tools. */
  local: SkillInfo[];
}
export type ToolWaitReason =
  | "queue"
  | "resource"
  | "retry"
  | "remote"
  | "interval";

export interface MessageView {
  parentToolCallId?: string;
  entryId?: string;
  versions?: string[];
  images?: ChatImageRef[];
  /** Files observed to be created or changed by a successful tool invocation. */
  outputPaths?: string[];
  artifacts?: LocalArtifact[];
  createdAt?: string;
  runStartedAt?: string;
  runElapsedMs?: number;
  id: string;
  role: "user" | "assistant" | "tool" | "summary";
  text: string;
  thinking?: string;
  toolId?: string;
  toolName?: string;
  args?: string;
  targetPath?: string;
  shellCwd?: string;
  timeoutSeconds?: number;
  exitCode?: number | null;
  startedAt?: string;
  /** Transient presentation state, only valid while status is waiting. */
  waitReason?: ToolWaitReason;
  status?:
    | "pending"
    | "waiting"
    | "running"
    | "success"
    | "error"
    | "timeout"
    | "cancelled";
  elapsed?: number;
  error?: string;
}
export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
  selection?: Selection;
  phase: Phase;
  runId?: string;
  error?: string;
  statusDetail?: string;
  revision?: number;
}
export interface ConversationSearchSnippet {
  before: string;
  match: string;
  after: string;
}
export interface ConversationSearchResult {
  id: string;
  title: string;
  updatedAt: string;
  /** First match in the current branch; absent when only the title matches. */
  snippet?: ConversationSearchSnippet;
  /** The user message starting the matching turn, for when the match is collapsed. */
  messageId?: string;
}
export interface ConversationView extends Conversation {
  withoutMemory?: boolean;
  branchId?: string;
  messages: MessageView[];
  usage?: UsageSnapshot;
  jevConsent?: JevSessionConsent;
}
export interface ChatEvent {
  conversationId: string;
  runId: string;
  sequence: number;
  type: string;
  view: ConversationView;
  globalUsage?: GlobalUsage;
  /**
   * Set when `view.messages` holds only the messages from this index on. The
   * earlier messages are unchanged since the event numbered `baseSequence`.
   */
  messagesFrom?: number;
  baseSequence?: number;
}
export interface AuthStep {
  loginId: string;
  promptId?: string;
  type: string;
  message?: string;
  url?: string;
  userCode?: string;
  options?: { id: string; label: string; description?: string }[];
  placeholder?: string;
}
export interface Recovery {
  editOf?: string;
  imageCount?: number;
  runId: string;
  conversationId: string;
  text: string;
  selection: Selection;
  startedAt: string;
}
export interface Bootstrap {
  mcp?: McpSnapshot;
  confluenceSites?: ConfluenceSite[];
  jira?: JiraConnection;
  github?: GitHubConnection;
  tavily?: TavilyConnection;
  jev?: JevConnection;
  globalUsage?: GlobalUsage;
  settings: Settings;
  providers: ProviderInfo[];
  conversations: Conversation[];
  paths: {
    root: string;
    runtime: string;
    sessions: string;
    userData: string;
    skills: string;
  };
  version: string;
  tools: string[];
  diagnostics: string[];
  recoveries: Recovery[];
}
/** Local calendar dates, YYYY-MM-DD, both inclusive. */
export interface DateRange {
  start: string;
  end: string;
}
export interface OverviewRequest extends DateRange {
  /** The period to compare with; absent for no comparison. */
  previous?: DateRange;
  /** First day of the week as a JavaScript weekday, 0 = Sunday. */
  weekStart: number;
}
export type OverviewTopicSource =
  | "jira"
  | "github"
  | "confluence"
  | "keyword"
  | "other";
export interface OverviewTopic {
  id: string;
  /** A Jira project key, repository, space key or keyword; absent for other. */
  label?: string;
  source: OverviewTopicSource;
  /** Known tokens only; see the overview's usage status. */
  tokens: number;
  conversationIds: string[];
}
export interface OverviewModel {
  /** Absent for usage without a model, such as conversation summaries. */
  provider?: string;
  model?: string;
}
export interface OverviewConversation {
  id: string;
  /** Absent when the conversation has neither a name nor a first message. */
  title?: string;
  topicId: string;
  /** Models used in the range, most recent first. */
  models: Required<OverviewModel>[];
  runs: number;
  usage: TokenUsage;
  lastAt: string;
  /** Local dates in the range with activity. */
  days: string[];
}
export interface Overview {
  range: DateRange;
  previous?: DateRange & {
    usage: TokenUsage;
    activeConversations: number;
    /** The period starts before the earliest retained session. */
    partial: boolean;
  };
  scope: "retained-local-sessions";
  /** Readable retained sessions, in any period. */
  retainedSessions: number;
  unreadableSessions: number;
  usage: TokenUsage;
  granularity: "day" | "week" | "month";
  trend: {
    start: string;
    end: string;
    usage: TokenUsage;
    runs: number;
    /** Same offset into the comparison period; absent without one. */
    previous?: TokenUsage;
  }[];
  /** Weekday rows (from weekStart) by local hour. Tokens are known tokens;
   * `partial` marks cells where some requests reported no usage. */
  activity: { tokens: number; runs: number; partial?: boolean }[][];
  activeDays: string[];
  sessions: {
    created: number;
    active: number;
    /** Active conversations started before the range. */
    continued: number;
    runs: number;
    failedRuns: number;
  };
  models: (OverviewModel & { runs: number; usage: TokenUsage })[];
  tools: { name: string; calls: number }[];
  topics: OverviewTopic[];
  conversations: OverviewConversation[];
}
export interface ReportSummaryModel {
  provider: string;
  model: string;
  /** Absent or "off" sends no thinking level. */
  thinking?: Thinking;
}
export interface ReportSummaryRequest extends DateRange {
  language: "en" | "zh";
}
export interface ReportSummary extends DateRange {
  /** One short sentence. */
  summary: string;
  /** Short phrases shown as separate bubbles. */
  highlights: string[];
  themes: { title: string; description: string; conversationIds: string[] }[];
  model: ReportSummaryModel;
  usage: TokenUsage;
  generatedAt: string;
  /** Identifies the conversations and requests the summary was made from. */
  fingerprint: string;
}
export interface ReportSummaryState {
  summary?: ReportSummary;
  /** Conversations or requests changed since the summary was made. */
  stale: boolean;
  /** Conversations in the range that a summary would cover. */
  conversations: number;
}
export interface ConversationFile {
  path: string;
  kind: "html" | "image" | "file" | "directory";
  /** Successful write/edit, observed shell output, or an explicit tool artifact. */
  produced?: boolean;
  issue?: "missing" | "unassociated" | "tooLarge" | "unavailable";
  /** Set when an open request revealed an executable file instead. */
  revealed?: boolean;
  content?: string;
}

export interface Requests {
  mcpSave: { input: { config: string }; output: McpSnapshot };
  mcpTest: { input: { name: string }; output: { tools: number } };
  mcpLogin: { input: { name: string; loginId: string }; output: void };
  mcpLogout: { input: { name: string }; output: McpSnapshot };
  jevSave: { input: JevSettingsInput; output: JevConnection };
  jevTest: { input: JevSettingsInput; output: string };
  jevRemove: { input: undefined; output: void };
  jevConsentReply: {
    input: {
      conversationId: string;
      requestId: string;
      allow: boolean;
      autoAllow?: boolean;
    };
    output: ConversationView;
  };
  jevConsentReset: {
    input: { conversationId: string; blocked: boolean };
    output: ConversationView;
  };
  conversationFile: {
    input: {
      id: string;
      path: string;
      action: "inspect" | "preview" | "open" | "reveal" | "chrome";
    };
    output: ConversationFile;
  };
  jiraSave: { input: JiraSettingsInput; output: JiraConnection };
  jiraTest: { input: JiraSettingsInput; output: string };
  jiraRemove: { input: undefined; output: void };
  githubSave: { input: GitHubSettingsInput; output: GitHubConnection };
  githubTest: { input: GitHubSettingsInput; output: string };
  githubRemove: { input: undefined; output: void };
  tavilySave: { input: TavilySettingsInput; output: TavilyConnection };
  tavilyTest: { input: TavilySettingsInput; output: string };
  tavilyUsage: {
    input: { refresh?: boolean } | undefined;
    output: TavilyUsageState;
  };
  tavilyRemove: { input: undefined; output: void };
  htmlFileAction: {
    input: {
      id: string;
      path?: string;
      code?: string;
      action: "chrome" | "reveal";
    };
    output: void;
  };
  previewHtml: { input: { id: string; path: string }; output: string };
  confluenceSave: {
    input: ConfluenceSiteInput;
    output: ConfluenceSite;
  };
  confluenceTest: { input: ConfluenceSiteInput; output: string };
  confluenceRemove: { input: { site: string }; output: void };
  artifact: {
    input: { id: string; action: "inspect" | "show" | "open" | "saveAs" };
    /** Executable files are shown in their folder instead of opened. */
    output: { file?: LocalArtifact; revealed?: boolean } | void;
  };
  bootstrap: { input: undefined; output: Bootstrap };
  settings: { input: Partial<Settings>; output: Settings };
  modelSelection: {
    input: {
      provider: string;
      reviewed: string[];
      selected: string[];
      seen?: string[];
    };
    output: Settings;
  };
  providers: { input: undefined; output: ProviderInfo[] };
  proxyDetect: { input: { shell?: boolean }; output: ProxyDetection };
  proxyTest: { input: ProxySettings; output: { proxy?: string } };
  proxyStatus: { input: Record<string, never>; output: NetworkStatus };
  login: {
    input: { provider: string; type: "api_key" | "oauth"; loginId: string };
    output: void;
  };
  authReply: {
    input: { loginId: string; promptId: string; value: string };
    output: void;
  };
  authCancel: { input: { loginId: string }; output: void };
  logout: { input: { provider: string }; output: void };
  azure: {
    input: {
      baseUrl: string;
      resource: string;
      apiVersion: string;
      deployments: string;
    };
    output: void;
  };
  test: { input: Selection; output: string };
  clearConnection: { input: { provider: string }; output: void };
  open: { input: { id: string }; output: ConversationView };
  /** Reads a conversation without making it the last opened one. */
  view: { input: { id: string }; output: ConversationView };
  rename: { input: { id: string; title: string }; output: void };
  searchConversations: {
    input: { query: string };
    output: ConversationSearchResult[];
  };
  /** Indexes conversations ahead of a search; gives way to any search. */
  prepareSearch: { input: Record<string, never>; output: void };
  /** Stops pending searches, and with `warmUp` the warm-up too. */
  cancelSearch: { input: { warmUp: boolean }; output: void };
  delete: { input: { id: string }; output: void };
  overview: { input: OverviewRequest; output: Overview };
  personal: { input: undefined; output: Personalization };
  changeMemory: {
    input: { revision: number; change: MemoryChange };
    output: Personalization;
  };
  organizeMemory: {
    input: { document: string };
    output: MemoryProposal;
  };
  /** Stops a manual organization; it then fails with MEMORY_CANCELLED. */
  cancelMemory: { input: undefined; output: void };
  /** Reads the saved summary for a range; never calls a model. */
  reportSummary: { input: ReportSummaryRequest; output: ReportSummaryState };
  generateReportSummary: {
    input: ReportSummaryRequest;
    output: ReportSummaryState;
  };
  send: {
    input: {
      conversationId?: string;
      withoutMemory?: boolean;
      requestId: string;
      text: string;
      images?: ChatImage[];
      selection: Selection;
    };
    output: ConversationView;
  };
  editMessage: {
    input: {
      conversationId: string;
      requestId: string;
      messageId: string;
      expectedBranchId: string;
      text: string;
      images: EditedChatImage[];
      selection: Selection;
    };
    output: ConversationView;
  };
  selectMessageVersion: {
    input: {
      conversationId: string;
      messageId: string;
      targetId: string;
      expectedBranchId: string;
    };
    output: ConversationView;
  };
  chatImage: {
    input: {
      conversationId: string;
      messageId: string;
      index: number;
      variant?: "thumbnail" | "original";
    };
    output: string;
  };
  prepareChatImage: {
    input: { image: ChatImage };
    output: PreparedChatImage;
  };
  recoveryImages: { input: { runId: string }; output: ChatImage[] };
  recoverMessageEdit: {
    input: { runId: string; expectedBranchId: string };
    output: ConversationView;
  };
  cancel: { input: { conversationId: string; runId: string }; output: void };
  model: {
    input: { id: string; selection: Selection };
    output: ConversationView;
  };
  external: { input: { url: string }; output: void };
  dismissRecovery: { input: { runId: string }; output: void };
  refreshModels: { input: { provider: string }; output: string };
  showPath: {
    input: { which: "root" | "runtime" | "sessions" | "userData" | "skills" };
    output: void;
  };
  skillsList: { input: undefined; output: SkillsSnapshot };
  skillsRefresh: { input: undefined; output: SkillsSnapshot };
  skillsToggle: {
    input: { id: string; enabled: boolean };
    output: SkillsSnapshot;
  };
  skillsReveal: { input: { id: string }; output: void };
}
export interface McpSnapshot {
  config: string;
  servers: {
    name: string;
    transport: "stdio" | "http";
    enabled: boolean;
    exposure: string;
    oauth: boolean;
    signedIn: boolean;
  }[];
  error?: string;
}
export interface ConfluenceSettingsInput {
  url: string;
  deployment: "data-center" | "cloud";
  email?: string;
  token?: string;
  cloudId?: string;
  tokenType: "classic" | "scoped";
}
export interface ConfluenceConnection extends Omit<
  ConfluenceSettingsInput,
  "token"
> {
  configured: boolean;
  error?: string;
}
/** Omitting site adds a new one; readOnly hides it from confluence_write. */
export interface ConfluenceSiteInput extends ConfluenceSettingsInput {
  site?: string;
  readOnly?: boolean;
}
export interface ConfluenceSite extends ConfluenceConnection {
  id: string;
  readOnly: boolean;
}
export interface LocalArtifact {
  id: string;
  name: string;
  path: string;
  size: number;
}
export interface WorkLensAPI {
  invoke<K extends keyof Requests>(
    method: K,
    input: Requests[K]["input"],
  ): Promise<Requests[K]["output"]>;
  onChat(listener: (event: ChatEvent) => void): () => void;
  onAuth(listener: (event: AuthStep) => void): () => void;
  onNetwork(listener: (status: NetworkStatus) => void): () => void;
}
declare global {
  interface Window {
    worklens: WorkLensAPI;
  }
}

export interface JiraSettingsInput {
  url: string;
  deployment: "data-center" | "cloud";
  email?: string;
  token?: string;
  cloudId?: string;
  tokenType: "classic" | "scoped";
}
export interface GitHubSettingsInput {
  url: string;
  token?: string;
}
export interface GitHubConnection extends Omit<GitHubSettingsInput, "token"> {
  configured: boolean;
  login?: string;
  serverVersion?: string;
  error?: string;
}
export interface TavilySettingsInput {
  url: string;
  token?: string;
}
export interface TavilyConnection extends Omit<TavilySettingsInput, "token"> {
  configured: boolean;
  plan?: string;
  error?: string;
}
export interface TavilyCreditUsage {
  used: number | null;
  limit: number | null;
}
export interface TavilyUsage {
  plan?: string;
  included: TavilyCreditUsage;
  paygo?: TavilyCreditUsage;
}
export interface TavilyUsageSnapshot extends TavilyUsage {
  fetchedAt: number;
  expiresAt: number;
}
export interface TavilyUsageState {
  usage?: TavilyUsageSnapshot;
  refreshAfter: number;
  error?: "rate_limit" | "unavailable";
}
export type ConnectorId = "confluence" | "jira" | "github" | "tavily" | "jev";
export interface JevSettingsInput {
  url: string;
  token?: string;
}
export interface JevConnection extends Omit<JevSettingsInput, "token"> {
  configured: boolean;
  error?: string;
}
export type JevPurpose = "rank" | "classify" | "check";
export interface JevApproval {
  id: string;
  conversationId: string;
  toolCallId: string;
  purpose: JevPurpose;
  endpoint: string;
  itemCount: number;
  /** Exact request body, prepared by the main process, without credentials. */
  payload: string;
}
export interface JevSessionConsent {
  blocked: boolean;
  autoAllowed?: boolean;
  approvedBatches: number;
  pending: JevApproval[];
}
export interface JiraConnection extends Omit<JiraSettingsInput, "token"> {
  configured: boolean;
  error?: string;
}
