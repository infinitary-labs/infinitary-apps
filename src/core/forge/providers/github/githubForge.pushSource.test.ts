import { expect, test } from "vitest";
import { stub } from "../../../../../tests/helpers/githubForgeStub";

// Outside review of PR #2403: publication must not turn a task's own change into a fork review.
test.each(["reader-tools/meter", undefined])("reads push-only source %s", async (source) => {
  const args = { branch: "docs/units", title: "docs: clarify meter units", body: "", base: "main" };
  const pull = {
    number: 23,
    html_url: "https://github.com/octo/meter/pull/23",
    title: args.title,
    head: { sha: "feedbeef", ref: args.branch, ...(source ? { repo: { full_name: source } } : {}) },
  };
  const { forge } = await stub({
    "POST /repos/octo/meter/pulls": () => ({ status: 201, json: pull }),
    "GET /repos/octo/meter/pulls": () => ({ json: [pull] }),
  });
  for (const change of [await forge.openChange(args), await forge.changeFor(args.branch)]) {
    expect(change?.number).toBe(23);
    expect(change).not.toHaveProperty("headRepo");
    if (source) expect(change).toHaveProperty("headPushRepo", "reader-tools/meter");
    else expect(change).not.toHaveProperty("headPushRepo");
  }
});
