import type { Message, Usage } from "@earendil-works/pi-ai";
import { estimateTokens } from "@earendil-works/pi-coding-agent";

const defaultLimits = { requests: 32, inputTokens: 2_000_000 };

export class RunBudget {
  private requests = 0;
  private inputTokens = 0;
  private estimateMargin = 0;

  constructor(private readonly limits = defaultLimits) {}

  check() {
    if (
      this.requests >= this.limits.requests ||
      this.inputTokens >= this.limits.inputTokens
    )
      throw new Error("CHAT_RUN_BUDGET");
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
      throw new Error("CHAT_RUN_BUDGET");

    this.requests++;
    this.inputTokens += projected;
    return (usage: Usage) => {
      const actual = usage.input + usage.cacheRead + usage.cacheWrite;
      if (actual > 0) {
        this.inputTokens += actual - projected;
        this.estimateMargin = Math.max(0, actual - estimate);
      }
    };
  }
}
