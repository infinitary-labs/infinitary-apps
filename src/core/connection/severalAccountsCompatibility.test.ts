import { type ForgesView, forgeSignInViewSchema, forgesViewSchema } from "@shared/forges";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// Several GitHub accounts (docs/forge.md, "Several accounts on a host";
// `several-github-accounts`): a view from before reads the forges view
// strictly, so it is answered and pushed the default account's row alone,
// with no account fields; a view naming the change reads every row.
it("leaves other accounts and the repositories' accounts out of the forges view for a view without the change", async () => {
  const row = (login: string, extra?: true) => ({
    host: "github.com",
    name: "GitHub",
    login,
    state: "ok" as const,
    commitIdentity: null,
    identityRevision: "c".repeat(64),
    projects: 2,
    since: 1_000,
    ...(extra ? { extra } : {}),
  });
  const view: ForgesView = {
    signIns: [row("work-account"), row("home-account", true)],
    hosts: [{ host: "github.com", name: "GitHub" }],
    flow: null,
    ended: { host: "github.com", end: "failed", already: "work-account", add: true },
    repoAccounts: { "github.com": { "some-org/private": "home-account" } },
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:forges:list" || channel === "inf:forges:make-default") return view;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: ["forge-commit-identity"] });
  const current = await connectClient(grant, {
    changes: ["forge-commit-identity", "several-github-accounts"],
  });
  const olderView = forgesViewSchema
    .omit({ repoAccounts: true })
    .extend({
      signIns: forgeSignInViewSchema.omit({ extra: true }).array(),
      ended: forgesViewSchema.shape.ended,
    })
    .strict();
  const { repoAccounts: _kept, ...rest } = view;
  const stripped = {
    ...rest,
    signIns: [view.signIns[0]],
    ended: { host: "github.com", end: "failed" },
  };

  expect(olderView.parse(await older.invoke("inf:forges:list", []))).toEqual(stripped);
  expect(
    olderView.parse(await older.invoke("inf:forges:make-default", ["github.com", "home-account"])),
  ).toEqual(stripped);
  expect(await current.invoke("inf:forges:list", [])).toEqual(view);
  at.events.emit("inf:forges", view);
  const pushed = await older.push((push) => push.channel === "inf:forges");
  expect(olderView.parse(pushed.payload)).toEqual(stripped);
  expect((await current.push((push) => push.channel === "inf:forges")).payload).toEqual(view);
  await older.close();
  await current.close();
});
