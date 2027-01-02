import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Core } from "@core/index";
import { git } from "../../src/core/workspace/git";
import { startBitbucketStub } from "../e2e/bitbucketStub";
import { gitToken, hostedRepository } from "../e2e/forgeStandIns";
import { GITHUB_STUB_KEY, startGitHubStub } from "../e2e/githubStub";
import { GITLAB_STUB_KEY, startGitLabStub } from "../e2e/gitlabStub";
import { cleanGitEnv, startGitHttpHost } from "./gitHttpHost";

/**
 * The phone's code-hosts part: a computer signed in nowhere, whose GitHub,
 * GitHub Enterprise, GitLab and Bitbucket are the journeys' stand-ins on this
 * computer, and whose git reaches a local `git http-backend` in place of every
 * host. So a private repository is really added and pushed to, nobody signs in
 * to anything real, and nothing leaves this computer.
 */

const PRIVATE = "octo/atlas";
/** A repository of an organization that has not approved the app, until it does. */
const ORGANIZATION = "acme";
const LIMITED = `${ORGANIZATION}/harbor-lights`;
const LIMITED_TOO = `${ORGANIZATION}/tide-tables`;
const ENTERPRISE = "github.example.com";
const GITLAB_CODE = "WDJBMJHT";

type Answer = "waiting" | "approved" | "refused";

/** GitLab's own code sign-in, which its API stand-in leaves out. */
async function startGitLabCodes() {
  let answer: Answer = "waiting";
  let base = "";
  const server = createServer((request, response) => {
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.url === "/oauth/authorize_device") {
      answer = "waiting";
      return send(200, {
        device_code: "phone",
        user_code: GITLAB_CODE,
        verification_uri: `${base}/oauth/device`,
        verification_uri_complete: `${base}/oauth/device?user_code=${GITLAB_CODE}`,
        expires_in: 300,
        interval: 1,
      });
    }
    if (answer === "waiting") return send(400, { error: "authorization_pending" });
    if (answer === "refused") return send(400, { error: "access_denied" });
    return send(200, {
      access_token: GITLAB_STUB_KEY,
      refresh_token: "invented-refresh",
      token_type: "Bearer",
      scope: "api write_repository",
      expires_in: 7200,
      created_at: Math.floor(Date.now() / 1000),
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    answer: (next: Answer) => (answer = next),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Set before the core starts, since it reads where each host is as it does. */
export async function standInCodeHosts(root: string) {
  const repositories = join(root, "code-host");
  mkdirSync(repositories);
  for (const name of [PRIVATE, LIMITED, LIMITED_TOO]) hostedRepository(repositories, name);
  const github = await startGitHubStub();
  github.setProjects([
    { fullName: PRIVATE, private: true },
    { fullName: LIMITED },
    { fullName: LIMITED_TOO },
  ]);
  const enterprise = await startGitHubStub({ host: ENTERPRISE });
  const gitlab = await startGitLabStub("gitlab.com");
  const codes = await startGitLabCodes();
  const bitbucket = await startBitbucketStub();
  const gitHost = await startGitHttpHost(
    (authorization) => gitToken(authorization) === GITHUB_STUB_KEY,
  );
  gitHost.setRoot(repositories);
  let limited = true;
  gitHost.hides((path) => limited && path.startsWith(`/${ORGANIZATION}/`));
  github.limitApps([ORGANIZATION]);
  const env: Record<string, string> = {
    ...github.env,
    INFINITARY_GITHUB_ENTERPRISE_API_URL: `${enterprise.url}/api/v3`,
    ...gitlab.env,
    INFINITARY_GITLAB_OAUTH_URL: codes.url,
    ...bitbucket.env,
    INFINITARY_GIT_UPSTREAM_URL: gitHost.origin,
  };
  const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);

  /** The sign-in requests the computer heard, in order, and never what one carried. */
  const asked: string[] = [];
  const answers: Record<string, () => void> = {
    "code-hosts-approve": () => {
      github.acceptSignIn();
      github.device.approve();
      codes.answer("approved");
    },
    "code-hosts-refuse": () => {
      github.device.deny();
      codes.answer("refused");
    },
    "code-hosts-expire": () => github.device.expire(),
    "code-hosts-organization-approves": () => {
      limited = false;
      github.limitApps([]);
    },
    "code-hosts-reject-keys": () => enterprise.rejectSignIn(),
    "code-hosts-take-keys": () => enterprise.acceptSignIn(),
  };
  const repository = (core: Core, name: string) =>
    core.services.repos.list().find((repo) => repo.name === name);
  return {
    heard: (channel: string): void => {
      if (channel.startsWith("inf:forges:sign-") || channel === "inf:forges:cancel")
        asked.push(channel);
    },
    command: async (core: Core, asks: string): Promise<unknown> => {
      const [method, command = ""] = asks.split(" ");
      if (method === "POST" && answers[command]) {
        answers[command]();
        return { ok: true };
      }
      switch (asks) {
        case "GET code-hosts-state": {
          const view = await core.dispatch("inf:forges:list", []);
          return {
            asked: [...asked],
            signIns: view.signIns.map(({ host, state, login }) => ({ host, state, login })),
            projects: core.services.repos.list().map((repo) => repo.name),
          };
        }
        // The card a request to add a private repository puts up, whose Add waits for a sign-in.
        case "POST code-hosts-private":
        case "POST code-hosts-limited":
        case "POST code-hosts-limited-too": {
          const names: Record<string, string> = {
            "code-hosts-private": PRIVATE,
            "code-hosts-limited": LIMITED,
          };
          const name = names[command] ?? LIMITED_TOO;
          const raised = await core.services.projectSetups.propose({
            kind: "clone",
            origin: `https://github.com/${name}.git`,
          });
          core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
          core.services.supervisor.cards.flushBroadcast();
          return { card: raised.cardId };
        }
        // Signed in to GitHub no more, as a computer that never was.
        case "POST code-hosts-sign-out":
          await core.dispatch("inf:forges:sign-out", ["github.com"]);
          return { ok: true };
        // GitHub no longer takes the sign-in, and the computer learns it from a read of its own.
        case "POST code-hosts-lapse":
          github.rejectSignIn();
          await core.dispatch("inf:forges:changes", []);
          return { ok: true };
        // A commit made in the added project, sent where it lives with the sign-in the phone made.
        case "POST code-hosts-push": {
          const project = repository(core, "atlas");
          if (!project) throw new Error("The private project was never added");
          const own = ["-c", "user.name=Ada", "-c", "user.email=ada@example.com"];
          await git(project.path, [...own, "commit", "--allow-empty", "-m", "From the phone"]);
          await git(project.path, ["push", "origin", "HEAD:refs/heads/from-the-phone"]);
          const pushed = execFileSync(
            "git",
            [
              "-C",
              join(repositories, `${PRIVATE}.git`),
              "log",
              "-1",
              "--format=%s",
              "from-the-phone",
            ],
            { env: cleanGitEnv(), encoding: "utf8" },
          );
          return { pushed: pushed.trim() };
        }
      }
      return undefined;
    },
    close: async (): Promise<void> => {
      for (const [name, value] of Object.entries(before))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      for (const host of [github, enterprise, gitlab, codes, bitbucket, gitHost])
        await host.close();
    },
  };
}
