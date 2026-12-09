export type RunBudgetReason =
  | "requests"
  | "input_tokens"
  | "projected_input_tokens";

export type RunBudgetDetails = {
  reason: RunBudgetReason;
  requests: number;
  requestLimit: number;
  inputTokens: number;
  inputTokenLimit: number;
  nextInputTokens: number;
};

export const runBudgetErrorCode = "CHAT_RUN_BUDGET";
const budgetPrefix = new RegExp(
  `^(?:Error:\\s*)*${runBudgetErrorCode}(?=\\s|$)`,
);

export function isRunBudgetError(text: string) {
  return budgetPrefix.test(text.trim());
}

// Run errors are persisted as text. Keep a stable code and numeric details so
// the renderer can explain the limit in either language, including in history.
export function formatRunBudgetError(details: RunBudgetDetails) {
  return `${runBudgetErrorCode} ${JSON.stringify(details)}`;
}

const isNonnegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function parseRunBudgetError(
  text: string,
): RunBudgetDetails | undefined {
  const source = text.trim();
  const prefix = budgetPrefix.exec(source);
  if (!prefix || source.length === prefix[0].length) return undefined;
  try {
    const value: unknown = JSON.parse(source.slice(prefix[0].length));
    if (!value || typeof value !== "object" || Array.isArray(value))
      return undefined;
    const {
      reason,
      requests,
      requestLimit,
      inputTokens,
      inputTokenLimit,
      nextInputTokens,
    } = value as Record<string, unknown>;
    if (
      reason !== "requests" &&
      reason !== "input_tokens" &&
      reason !== "projected_input_tokens"
    )
      return undefined;
    if (
      !isNonnegativeInteger(requests) ||
      !isNonnegativeInteger(requestLimit) ||
      requestLimit === 0 ||
      !isNonnegativeInteger(inputTokens) ||
      !isNonnegativeInteger(inputTokenLimit) ||
      inputTokenLimit === 0 ||
      !isNonnegativeInteger(nextInputTokens) ||
      (reason === "projected_input_tokens" && nextInputTokens === 0)
    )
      return undefined;
    return {
      reason,
      requests,
      requestLimit,
      inputTokens,
      inputTokenLimit,
      nextInputTokens,
    };
  } catch {
    // Legacy errors have only the code; malformed details must not become
    // plausible usage figures or arbitrary translated text.
    return undefined;
  }
}
