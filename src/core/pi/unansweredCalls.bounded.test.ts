import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { answerUnansweredCalls, UNANSWERED_CALL_TEXT } from "./unansweredCalls";

/**
 * The rule: before a conversation's next request, every tool call in it has
 * exactly one answer, right after the message that made it, whatever was saved
 * in between; nothing said later is lost or moved; and a disk that refuses an
 * answer leaves the open conversation as it was. Checked on Pi's own
 * `SessionManager`, in memory, for every mix of up to three calls and saved
 * results, with up to three later entries of every kind in every order. What a
 * file opened again reads after a refusal part way is not checked.
 */

const AT = Date.parse("2027-01-02T09:41:07.312Z");
const USAGE = {
  input: 812,
  output: 64,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 876,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
type Calling = Parameters<SessionManager["appendMessage"]>[0] & { role: "assistant" };
const reply = (content: Calling["content"], stopReason: Calling["stopReason"]): Calling => ({
  role: "assistant",
  content,
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-opus-5",
  usage: USAGE,
  stopReason,
  timestamp: AT,
});

/** What can come between the call and the next request with no answer from the model. */
const LATER: Record<string, (manager: SessionManager, nth: number) => void> = {
  "a prompt nobody answered": (manager, nth) =>
    manager.appendMessage({ role: "user", content: `Prompt ${nth}`, timestamp: AT }),
  "a failed reply": (manager, nth) =>
    manager.appendMessage(reply([{ type: "text", text: `Failed ${nth}` }], "error")),
  "a cut reply": (manager, nth) =>
    manager.appendMessage(reply([{ type: "text", text: `Cut ${nth}` }], "aborted")),
  "the contract's stamp": (manager, nth) => manager.appendCustomEntry("fm-contract", { nth }),
  "a thinking level": (manager, nth) =>
    manager.appendThinkingLevelChange(["low", "medium", "high"][nth] ?? "off"),
  "a model": (manager, nth) => manager.appendModelChange("anthropic", `claude-${nth}`),
  "a cache kept warm": (manager) =>
    manager.appendUsage("cache_warm", "anthropic", "claude-opus-5", USAGE),
};
const ORDERS = [1, 2, 3].reduce<string[][]>(
  (orders, length) => [
    ...orders,
    ...orders
      .filter((order) => order.length === length - 1)
      .flatMap((order) => Object.keys(LATER).map((kind) => [...order, kind])),
  ],
  [[]],
);
/** Every count of calls with every set of their results saved, at least one missing. */
const MIXES = [1, 2, 3].flatMap((calls) =>
  Array.from({ length: 2 ** calls - 1 }, (_, saved) =>
    Array.from({ length: calls }, (_, nth) => ({
      id: `call_${nth}`,
      saved: !!(saved & (1 << nth)),
    })),
  ),
);

function conversation(calls: (typeof MIXES)[number], order: string[]) {
  const manager = SessionManager.inMemory();
  manager.appendMessage({ role: "user", content: "How is the crew?", timestamp: AT });
  manager.appendMessage(
    reply(
      calls.map(({ id }) => ({ type: "toolCall", id, name: "crew_status", arguments: {} })),
      "toolUse",
    ),
  );
  for (const { id, saved } of calls)
    if (saved)
      manager.appendMessage({
        role: "toolResult",
        toolCallId: id,
        toolName: "crew_status",
        content: [{ type: "text", text: `Result of ${id}` }],
        isError: false,
        timestamp: AT,
      });
  const before = manager.getBranch().length;
  for (const [nth, kind] of order.entries()) LATER[kind]?.(manager, nth);
  const later = manager.getBranch().slice(before);
  return { manager, before, later };
}
const said = (manager: SessionManager) => manager.buildSessionProjection();

it("answers every call once, right after its message, and keeps what was said later", () => {
  for (const calls of MIXES)
    for (const order of ORDERS) {
      const { manager, before, later } = conversation(calls, order);
      const was = said(manager);
      const missing = calls.filter(({ saved }) => !saved);
      const name = `${JSON.stringify(calls)} then ${order.join(", ")}`;
      expect(answerUnansweredCalls(manager, AT), name).toBe(missing.length);

      const now = said(manager);
      const answers = now.messages.slice(2, 2 + calls.length);
      expect(
        answers
          .map((message) => (message.role === "toolResult" ? message.toolCallId : message.role))
          .sort(),
        name,
      ).toEqual(calls.map(({ id }) => id));
      for (const answer of answers) {
        if (answer.role !== "toolResult") throw new Error(name);
        const saved = calls.find(({ id }) => id === answer.toolCallId)?.saved;
        expect(answer.content, name).toEqual([
          { type: "text", text: saved ? `Result of ${answer.toolCallId}` : UNANSWERED_CALL_TEXT },
        ]);
      }
      expect(now.messages.slice(2 + calls.length), name).toEqual(was.messages.slice(before));
      expect([now.thinkingLevel, now.model], name).toEqual([was.thinkingLevel, was.model]);
      const stamps = (entries: typeof later) =>
        entries.flatMap((entry) => (entry.type === "custom" ? [entry.data] : []));
      expect(stamps(manager.getBranch()), name).toEqual(stamps(later));
      expect(
        manager.getEntries().filter(({ type }) => type === "usage"),
        `${name}: a cost counts once`,
      ).toHaveLength(order.filter((kind) => kind === "a cache kept warm").length);
      expect(answerUnansweredCalls(manager, AT), `${name}: asked again`).toBe(0);
    }
});

/** Every way the answers and what they write again reach the disk. */
const WRITES = [
  "appendMessage",
  "appendCustomEntry",
  "appendThinkingLevelChange",
  "appendModelChange",
] as const;

it("leaves the open conversation as it was when the disk refuses any write of it, and answers when asked again", () => {
  const order = [
    "a failed reply",
    "the contract's stamp",
    "a thinking level",
    "a model",
    "a prompt nobody answered",
  ];
  for (const calls of MIXES) {
    const missing = calls.filter(({ saved }) => !saved).length;
    for (let refused = 0; refused < missing + order.length; refused += 1) {
      const { manager } = conversation(calls, order);
      const path = manager.getBranch();
      let write = 0;
      const disk = WRITES.map((method) => {
        const append = manager[method].bind(manager) as (...args: unknown[]) => string;
        return vi.spyOn(manager, method).mockImplementation((...args: unknown[]) => {
          if (write++ === refused) throw new Error("ENOSPC: no space left on device, write");
          return append(...args);
        });
      });
      const name = `${JSON.stringify(calls)}, write ${refused}`;
      expect(() => answerUnansweredCalls(manager, AT), name).toThrow("ENOSPC");
      for (const writing of disk) writing.mockRestore();
      expect(manager.getBranch(), name).toEqual(path);
      expect(answerUnansweredCalls(manager, AT), name).toBe(missing);
      expect(said(manager).messages, name).toHaveLength(2 + calls.length + 2);
    }
  }
});
