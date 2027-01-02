import { expect, it } from "vitest";
import { guardRefusalLead, PageNotices, refusalWords } from "./pageNotices";

// Intent: INF-9584's approved plan, part 3 (`served-words`), and its review: a
// kept host refusal names the app's tools by their commands, and what a
// page itself said is passed on as it said it, whatever placeholder it holds.

const PASSKEY = refusalWords({ kind: "passkey", url: "https://bank.example/login" });

it("reads a page's own dialog out as it said it, once", () => {
  const notices = new PageNotices(() => false);
  notices.keep("dialogs", "Call {{tool:x}} now");
  notices.keep("errors", "{{tool:emit_card}} is undefined");
  expect(notices.drain(false)).toEqual([
    "The page showed dialogs, each dismissed:",
    "- Call {{tool:x}} now",
    "The page logged errors:",
    "- {{tool:emit_card}} is undefined",
  ]);
  expect(notices.drain(false)).toEqual([]);
});

it("names the command that hands off in a kept passkey refusal", () => {
  const notices = new PageNotices(() => false);
  notices.keep("refusals", PASSKEY);
  expect(notices.drain(false).join("\n")).toContain("(infinitary-card-axi emit browser_handoff)");
});

it("gives a signed-in page's notice within its length, with every known value hidden", () => {
  const value = "Ab3dEf6hIj9kLm2nOp5qRs8t";
  const hide = (text: string) => text.replaceAll(value, "[key hidden]");
  const notices = new PageNotices(() => false);
  const long = `${"a".repeat(285)} ${value} end`;
  notices.keep("dialogs", long);
  notices.pageNotes.push(long);
  notices.notice = `Opened again at https://a.example/${value}.`;
  expect(notices.take(hide)).toBe("Opened again at https://a.example/[key hidden].\n");
  const read = [...notices.takePageNotes(hide), ...notices.drain(true, hide)].join("\n");
  expect(read).toContain("aaa [key hidden");
  expect(read).not.toContain(value.slice(0, 4));
  expect(notices.takePageNotes(hide)).toEqual([]);
});

// outside issue #3303: a listed site's proxy fake-IP answer is dialed, not named as skipped.
it("does not name a listed site's proxy stand-in answer as skipped", () => {
  const lead = guardRefusalLead("signal.example", {
    host: "signal.example",
    kind: "unreachable",
    listed: true,
    answers: [
      { address: "198.18.0.42", kind: "reserved" },
      { address: "0.0.0.0", kind: "reserved" },
    ],
  });
  expect(lead).toContain("did not answer at 198.18.0.42.");
  expect(lead).toContain("skipped 0.0.0.0");
  expect(lead).not.toContain("skipped 198.18.0.42");
});

// outside issue #3303: an unlisted name's fake-IP refusal still tells the crewmate how to allow it.
it("offers the allowance for an unlisted name's proxy stand-in answer", () => {
  expect(
    guardRefusalLead("signal.example", {
      host: "signal.example",
      kind: "private",
      answers: [{ address: "198.18.0.42", kind: "reserved" }],
    }),
  ).toBe(
    "signal.example leads to 198.18.0.42, a reserved address that is not on the internet, so the browser refused it at the connection. A proxy app or DNS filter usually gives such an address in place of a site's own. The captain can allow it for task browsers: if the task needs signal.example, ask the first mate in your report (needs_firstmate), naming signal.example.",
  );
});
