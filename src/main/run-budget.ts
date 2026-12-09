import type { Message, Usage } from "@earendil-works/pi-ai";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import {
  formatRunBudgetError,
  type RunBudgetReason,
} from "../shared/run-budget-error";

// This is cumulative provider input across one response, including cached
// context resent on every request, not the model's single-request context limit.
// Allow a ~65K prompt to use the 96-request tool-loop allowance (~6.3M input),
// while retaining a finite ceiling for unusually large or runaway responses.
const defaultLimits = { requests: 96, inputTokens: 8_000_000 };

export class RunBudgetExceededError extends Error {}

export class RunBudget {
  private requests = 0;
  private inputTokens = 0;
  private estimateMargin = 0;

  constructor(private readonly limits = defaultLimits) {}

  private exceeded(reason: RunBudgetReason, nextInputTokens = 0) {
    return new RunBudgetExceededError(
      formatRunBudgetError({
        reason,
        requests: this.requests,
        requestLimit: this.limits.requests,
        inputTokens: this.inputTokens,
        inputTokenLimit: this.limits.inputTokens,
        nextInputTokens,
      }),
    );
  }

  check() {
    if (this.requests >= this.limits.requests) throw this.exceeded("requests");
    if (this.inputTokens >= this.limits.inputTokens)
      throw this.exceeded("input_tokens");
  }

  start(messages: readonly Message[]) {
    this.check();
    const estimate = messages.reduce(
      (total, message) => total + estimateTokens(message),
      0,
    );
    // Use the latest reported difference to adjust the generic token estimate
    // for this run. Provider usage still determines the completed call's cost.
    const projected = estimate + this.estimateMargin;
    if (this.inputTokens + projected > this.limits.inputTokens)
      throw this.exceeded("projected_input_tokens", projected);

    this.requests++;
    this.inputTokens += projected;
    return (usage: Usage) => {
      const reported = [usage.input, usage.cacheRead, usage.cacheWrite];
      if (reported.some((tokens) => !Number.isFinite(tokens) || tokens < 0))
        return;
      const actual = Math.round(
        usage.input + usage.cacheRead + usage.cacheWrite,
      );
      const inputTokens = this.inputTokens - projected + actual;
      if (actual > 0 && Number.isSafeInteger(inputTokens)) {
        this.inputTokens = inputTokens;
        this.estimateMargin = Math.max(0, actual - estimate);
      }
    };
  }
}
