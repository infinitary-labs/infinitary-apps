import { afterEach, describe, expect, it, vi } from "vitest";
import { startClientLog } from "./clientLog";

function fake() {
  const handlers: Record<string, ((e: Event) => void)[]> = {};
  const target = {
    addEventListener: (name: string, fn: (e: Event) => void) => {
      handlers[name] = [...(handlers[name] ?? []), fn];
    },
    removeEventListener: (name: string, fn: (e: Event) => void) => {
      handlers[name] = (handlers[name] ?? []).filter((h) => h !== fn);
    },
  };
  const con = { error: vi.fn(), warn: vi.fn() } as unknown as Console;
  return { handlers, target, con };
}

afterEach(() => vi.useRealTimers());

describe("the page's client log", () => {
  it("holds lines until a sender attaches, then sends them redacted", async () => {
    vi.useFakeTimers();
    const { target, con, handlers } = fake();
    const log = startClientLog("tok-abcdefgh", { target, console: con });
    con.error("bad", { a: 1 }, "link #token=tok-abcdefgh");
    con.warn("careful");
    const sent: unknown[] = [];
    log.attach((page, entries) => sent.push({ page, entries }));
    await vi.runAllTimersAsync();
    const entries = (sent[0] as { entries: { level: string; text: string }[] }).entries;
    expect(entries.map((e) => e.level)).toEqual(["error", "warn"]);
    expect(entries[0]?.text).toBe('bad {"a":1} link #token=[redacted]');
    handlers.error?.[0]?.({
      message: "Boom",
      filename: "http://h/a.js?x=1",
      lineno: 3,
      colno: 4,
    } as unknown as Event);
    handlers.unhandledrejection?.[0]?.({ reason: new Error("nope") } as unknown as Event);
    await vi.runAllTimersAsync();
    const later = sent
      .slice(1)
      .flatMap((s) => (s as { entries: { level: string; text: string }[] }).entries);
    expect(later[0]).toMatchObject({ level: "uncaught", text: "Boom (http://h/a.js:3:4)" });
    expect(later[1]?.level).toBe("rejection");
    log.stop();
  });
  it("sends everything it holds again when asked, and limits a flood", async () => {
    vi.useFakeTimers();
    const { target, con } = fake();
    const log = startClientLog("tok-abcdefgh", { target, console: con });
    const sent: number[] = [];
    log.attach((_p, entries) => sent.push(entries.length));
    for (let i = 0; i < 60; i++) log.add("error", `n${i}`);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(20);
    await vi.runAllTimersAsync();
    expect(sent.reduce((a, b) => a + b, 0)).toBe(60);
    sent.length = 0;
    log.resend();
    await vi.runAllTimersAsync();
    expect(sent.reduce((a, b) => a + b, 0)).toBe(60);
    log.stop();
  });
});
