import { describe, expect, it } from "vitest";
import { DaybreakFailure, DaybreakRequest } from "../src/core/pi/daybreakRequest";
import { daybreakSelectionSchema, supportsDaybreak } from "../src/shared/daybreak";

const model = { provider: "openai-codex", id: "gpt-6.2-sol" };
const account = { accountId: "acct_work", enabled: true, generation: 0 };
const payload = {
  model: "gpt-6.2-sol",
  input: [{ role: "user", content: [{ type: "input_text", text: "Reply with OK." }] }],
  stream: true,
  access_programs: { cyber: "standard" },
};
const completed = (type: string, program?: string, id = "resp_work") => ({
  type,
  response: {
    id,
    status: "completed",
    output: [],
    ...(program === undefined ? {} : { access_programs: { cyber: program } }),
  },
});

// The account-setting specification requires per-request snapshots and provider confirmation;
// the broader OpenAI scope explicitly rules out a single-model allowlist and compatible gateways.
describe("Daybreak request policy", () => {
  it.each([
    ["openai-codex", "openai-codex-responses", undefined, true],
    ["openai-codex", "openai-responses", undefined, false],
    ["openai", "openai-responses", "https://api.openai.com/v1", true],
    ["fm-custom-0123456789abcdef", "openai-responses", "https://api.openai.com/v1/", true],
    ["fm-custom-0123456789abcdef", "openai-completions", "https://api.openai.com/v1", false],
    ["fm-custom-0123456789abcdef", "openai-responses", "https://api.groq.com/openai/v1", false],
    ["xai", "openai-responses", "https://api.openai.com/v1", false],
    ["openai", "openai-responses", "https://api.openai.com.example.net/v1", false],
    ["openai", "openai-responses", "http://api.openai.com/v1", false],
    ["openai", "openai-responses", "https://api.openai.com/v1?route=other", false],
  ])("guards the route %s/%s at %s", (provider, api, base, supported) => {
    expect(supportsDaybreak({ provider, api }, base)).toBe(supported);
  });

  it("replaces only cyber without mutating the caller's payload", () => {
    const request = new DaybreakRequest(account, model);
    const sent = request.payload(payload, true, 0);
    expect(sent).toEqual({ ...payload, access_programs: { cyber: "daybreak_blue" } });
    expect(payload.access_programs.cyber).toBe("standard");
    expect(request.read()).toMatchObject({ requested: true, sent: true, phase: "sent" });
    expect(daybreakSelectionSchema.parse(request.read())).toEqual(request.read());
  });

  it("off leaves the payload alone and never claims Standard", () => {
    const request = new DaybreakRequest({ ...account, enabled: false }, model);
    expect(request.payload(payload, false, 9)).toBe(payload);
    request.event(completed("response.completed", "standard"));
    request.finish();
    expect(request.read()).toMatchObject({ requested: false, sent: false });
    expect(request.read().reported).toBeUndefined();
  });

  it("snapshots the choice independently of a concurrent toggle and another account", () => {
    const choice = { ...account };
    const first = new DaybreakRequest(choice, model);
    choice.enabled = false;
    const next = new DaybreakRequest(choice, model);
    const other = new DaybreakRequest({ ...choice, accountId: "acct_personal" }, model);
    expect(first.payload(payload, true, 0)).toMatchObject({
      access_programs: { cyber: "daybreak_blue" },
    });
    expect(next.payload(payload, true, 0)).toBe(payload);
    expect(other.payload(payload, true, 0)).toBe(payload);
    const reading = first.read();
    reading.model.id = "changed-by-reader";
    expect(first.read().model.id).toBe("gpt-6.2-sol");
    expect(
      new Set([first.read().requestId, next.read().requestId, other.read().requestId]).size,
    ).toBe(3);
  });

  it.each(
    [null, [], "invalid", { access_programs: null }, { access_programs: [] }].map((body) => [body]),
  )("refuses malformed opted-in payload %j before recording a send", (body) => {
    const request = new DaybreakRequest(account, model);
    expect(() => request.payload(body, true, 0)).toThrowError(new DaybreakFailure("payload"));
    expect(request.read()).toMatchObject({ sent: false, phase: "failed", failure: "payload" });
  });

  it("refuses an unsupported route without sending the selected program", () => {
    const request = new DaybreakRequest(account, model);
    expect(() => request.payload(payload, false, 0)).toThrowError(
      new DaybreakFailure("unsupported-route"),
    );
    expect(request.read().sent).toBe(false);
  });

  it("refuses a prepared request when its account's login changes", () => {
    const request = new DaybreakRequest(account, model);
    expect(() => request.payload(payload, true, 1)).toThrowError(
      new DaybreakFailure("changed-login"),
    );
    expect(request.read().sent).toBe(false);
  });

  it.each(["response.completed", "response.done"])(
    "confirms only %s for its own response",
    (type) => {
      const changes: string[] = [];
      const request = new DaybreakRequest(account, model, (selection) =>
        changes.push(selection.phase),
      );
      // Preparing both first catches confirmation shared between concurrent requests.
      const next = new DaybreakRequest(account, model);
      request.payload(payload, true, 0);
      request.event({ type: "response.created", response: { id: "resp_work" } });
      request.event(completed(type, "daybreak_blue"));
      request.event(completed(type, "daybreak_blue"));
      request.finish();
      expect(changes).toEqual(["requested", "sent", "confirmed"]);
      expect(request.read().reported).toBe("daybreak_blue");
      next.payload(payload, true, 0);
      expect(next.read().phase).toBe("sent");
      expect(next.read().reported).toBeUndefined();
      expect(() => next.finish()).toThrowError(new DaybreakFailure("unconfirmed"));
    },
  );

  it.each([undefined, "standard", "daybreak_red", "future_program"])(
    "does not turn provider report %s into Blue confirmation",
    (program) => {
      const request = new DaybreakRequest(account, model);
      request.payload(payload, true, 0);
      request.event(completed("response.completed", program));
      expect(() => request.finish()).toThrowError(new DaybreakFailure("unconfirmed"));
      expect(request.read()).toMatchObject({ requested: true, sent: true, phase: "unconfirmed" });
      expect(request.read().reported).toBe(program);
    },
  );

  it("does not confirm a completion for another response", () => {
    const request = new DaybreakRequest(account, model);
    request.payload(payload, true, 0);
    request.event({ type: "response.created", response: { id: "resp_work" } });
    request.event(completed("response.done", "daybreak_blue", "resp_personal"));
    expect(() => request.finish()).toThrowError(new DaybreakFailure("unconfirmed"));
  });

  it("keeps a failed request failed when a completion arrives late", () => {
    const request = new DaybreakRequest(account, model);
    request.payload(payload, true, 0);
    request.fail("interrupted");
    request.event(completed("response.done", "daybreak_blue"));
    expect(() => request.finish()).toThrowError(new DaybreakFailure("interrupted"));
    expect(() => request.payload(payload, true, 0)).toThrowError(
      new DaybreakFailure("interrupted"),
    );
    expect(request.read()).toMatchObject({
      requested: true,
      phase: "failed",
      failure: "interrupted",
    });
  });
});
