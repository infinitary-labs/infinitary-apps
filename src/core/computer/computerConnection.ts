import { MacComputerDriver } from "./driver";
import type { ComputerConnection } from "./types";

export class MacComputerConnection implements ComputerConnection {
  private driver = new MacComputerDriver();
  async call(_command: string, op: string, input: Record<string, unknown>) {
    if (op === "computer.list") {
      const app = String(input.app ?? "");
      const r = await this.driver.list(app);
      return {
        kind: "answer" as const,
        answer: { text: JSON.stringify(r), data: r as Record<string, unknown> },
      };
    }
    if (op === "computer.click") {
      const app = String(input.app ?? "");
      const ref = String(input.ref ?? "");
      const r = await this.driver.click(app, ref);
      return {
        kind: "answer" as const,
        answer: {
          text: JSON.stringify(r),
          data: r as Record<string, unknown>,
          refused: r.ok ? undefined : "refused",
        },
      };
    }
    if (op === "computer.set-value") {
      const app = String(input.app ?? "");
      const ref = String(input.ref ?? "");
      const value = String(input.value ?? "");
      const r = await this.driver.setValue(app, ref, value);
      return {
        kind: "answer" as const,
        answer: {
          text: JSON.stringify(r),
          data: r as Record<string, unknown>,
          refused: r.ok ? undefined : "refused",
        },
      };
    }
    return {
      kind: "answer" as const,
      // i18n-exempt: served to a crewmate in English
      answer: { text: "That is not a computer operation.", refused: "invalid" },
    };
  }
}
