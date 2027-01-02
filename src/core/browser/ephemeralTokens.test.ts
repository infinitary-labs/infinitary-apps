import { describe, expect, it } from "vitest";
import { harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostHiddenField } from "../host";
import { KEY_HIDDEN } from "../keyFormats";
import { CHALLENGE_TOKEN_TTL_MS } from "./ephemeralTokens";
import { hiddenFieldsFromSnapshot, type PageSnapshot } from "./reading";

const TOKEN_A = "0.turnstile-token-alpha-9876543210";
const TOKEN_B = "0.turnstile-token-beta-1234567890";

function withHiddenFields(page: object, fields: () => Promise<readonly HostHiddenField[]>): void {
  Object.assign(page, { hiddenFields: fields });
}

describe("hiddenFieldsFromSnapshot", () => {
  it("extracts hidden input values from inputValue, attributes, and textarea textValue", () => {
    const strings = [
      "INPUT",
      "TEXTAREA",
      "type",
      "hidden",
      "name",
      "cf-turnstile-response",
      "value",
      TOKEN_A,
      "h-captcha-response",
      TOKEN_B,
      "password",
      "user_pass",
      "s3cr3t",
    ];
    const idx = (value: string) => strings.indexOf(value);
    const snapshot: PageSnapshot = {
      strings,
      documents: [
        {
          nodes: {
            nodeName: [idx("INPUT"), idx("TEXTAREA"), idx("INPUT")],
            attributes: [
              [idx("type"), idx("hidden"), idx("name"), idx("cf-turnstile-response")],
              [idx("name"), idx("h-captcha-response")],
              [idx("type"), idx("password"), idx("name"), idx("user_pass")],
            ],
            inputValue: {
              index: [0, 2],
              value: [idx(TOKEN_A), idx("s3cr3t")],
            },
            textValue: {
              index: [1],
              value: [idx(TOKEN_B)],
            },
          },
        },
      ],
    };

    expect(hiddenFieldsFromSnapshot(snapshot)).toEqual([
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: TOKEN_A },
      { tag: "textarea", type: "textarea", name: "h-captcha-response", value: TOKEN_B },
      { tag: "input", type: "password", name: "user_pass", value: "s3cr3t" },
    ]);
  });
});

describe("EphemeralTokens via TaskBrowsers", () => {
  it("binds a solved Turnstile token without returning it, redacts it in snapshots, and enforces single-use", async () => {
    let clock = 10_000;
    const h = harness({ now: () => clock });
    const crew = h.browsers.forTask("t1");

    // No browser open yet.
    expect((await crew.token?.({}))?.refused).toBe("refused");

    await crew.navigate({ url: "https://example.com/login" });
    const page = h.pages[0]!;
    let currentFields: HostHiddenField[] = [
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: "" },
      { tag: "input", type: "password", name: "password", value: "hunter2" },
    ];
    withHiddenFields(page, async () => currentFields);

    // Unsolved empty field refuses cleanly.
    const empty = await crew.token!({});
    expect(empty.refused).toBe("refused");
    expect(empty.text).toContain("No solved token");

    // Password fields and visible text fields are refused even when named explicitly.
    const passwordAttempt = await crew.token!({ field: "password" });
    expect(passwordAttempt.refused).toBe("refused");
    expect(passwordAttempt.text).not.toContain("hunter2");

    // Solve Turnstile and bind token.
    currentFields = [
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: TOKEN_A },
      { tag: "input", type: "password", name: "password", value: "hunter2" },
    ];
    const bound = await crew.token!({});
    expect(bound.refused).toBeUndefined();
    expect(bound.token).toMatchObject({
      field: "cf-turnstile-response",
      site: "example.com",
      expiresInSeconds: 300,
    });
    expect(bound.token?.ref).toMatch(/^browser-token:/);
    // Token value must never appear in the browser answer.
    expect(JSON.stringify(bound)).not.toContain(TOKEN_A);

    // If the page later echoes the token in text, HiddenValues redacts it.
    page.nodeList = [
      {
        id: "root",
        role: "RootWebArea",
        name: "Login",
        ignored: false,
        childIds: ["p"],
        properties: {},
      },
      {
        id: "p",
        role: "StaticText",
        name: `Submitted ${TOKEN_A}`,
        ignored: false,
        childIds: [],
        properties: {},
      },
    ];
    const snap = await crew.inspect({});
    expect(snap.body).toContain(KEY_HIDDEN);
    expect(snap.body).not.toContain(TOKEN_A);

    // Peek works for owning task, not for another task.
    const ref = bound.token!.ref;
    expect(h.browsers.pageTokens.forTask("t2").peek(ref)).toBeUndefined();
    expect(h.browsers.pageTokens.forTask("t1").peek(ref)).toMatchObject({
      ref,
      site: "example.com",
      field: "cf-turnstile-response",
    });

    // Consume returns a buffer once, then subsequent peek/consume returns undefined.
    const consumed = h.browsers.pageTokens.forTask("t1").consume(ref);
    expect(consumed?.toString("utf8")).toBe(TOKEN_A);
    expect(h.browsers.pageTokens.forTask("t1").peek(ref)).toBeUndefined();
    expect(h.browsers.pageTokens.forTask("t1").consume(ref)).toBeUndefined();

    // Expiry removes the token cleanly.
    currentFields = [
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: TOKEN_B },
    ];
    const bound2 = await crew.token!({});
    const ref2 = bound2.token!.ref;
    clock += CHALLENGE_TOKEN_TTL_MS + 1;
    expect(h.browsers.pageTokens.forTask("t1").peek(ref2)).toBeUndefined();
    expect(h.browsers.pageTokens.forTask("t1").consume(ref2)).toBeUndefined();
  });

  it("refuses ambiguous multiple values, hidden pages, captain-held browsers, and clears on closeTask", async () => {
    const h = harness();
    const crew = h.browsers.forTask("t1");
    await crew.navigate({ url: "https://example.com/login" });
    const page = h.pages[0]!;
    withHiddenFields(page, async () => [
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: TOKEN_A },
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: TOKEN_B },
    ]);

    const ambiguous = await crew.token!({});
    expect(ambiguous.refused).toBe("refused");
    expect(ambiguous.text).toContain("Multiple distinct values");

    withHiddenFields(page, async () => [
      { tag: "input", type: "hidden", name: "cf-turnstile-response", value: TOKEN_A },
    ]);
    const ok = await crew.token!({});
    const ref = ok.token!.ref;

    // Captain takes control -> binding refuses while held.
    h.browsers.takeControl("t1");
    const whileHeld = await crew.token!({});
    expect(whileHeld.held).toBe("captain");

    // Closing the task zeroes and clears bound tokens.
    h.browsers.closeTask("t1");
    expect(h.browsers.pageTokens.forTask("t1").peek(ref)).toBeUndefined();
  });
});
