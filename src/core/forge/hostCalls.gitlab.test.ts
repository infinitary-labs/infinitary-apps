import { describe, expect, it } from "vitest";
import { ROUND_FAST_MS, WatchGate } from "../orchestrator/watchGate";
import { CallsHeld, forRound, HostCalls } from "./hostCalls";

/**
 * GitLab.com's two limits on one sign-in, as they held the app's GitLab
 * sign-in past its minute limit for a whole day (Dec 29, 2026: 104 to 129 of
 * 100 a minute, every hour; docs/forge.md, "Sharing the calls that are
 * left"): the app's calls stay under the minute's limit and the hour's, leave
 * room for calls made outside the app, such as a deploy from a crewmate's
 * shell, and count every computer on the sign-in.
 *
 * The host stands in for GitLab.com by its own code: a Free user's API calls
 * count on a burst limit of 100 a minute and a sustained limit of 5,000 an
 * hour, and each answer names only the limit with the fewest calls left
 * (`Gitlab::Middleware::RackAttackHeaders`), with `RateLimit-Limit` scaled to
 * a minute and rounded up (`RequestThrottleData#rounded_limit`). Each answer
 * names its window's end. GitLab's own code names the clock's next whole
 * period (`RequestThrottleData#retry_after`), but GitLab.com's answers on Dec
 * 29, 2026 named an hour ending at 23:15:18 and a minute ending at 23:16:18,
 * so the host keeps both: windows on the clock's whole periods, and windows
 * that begin at their first call.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const SIGN_IN = "gitlab.com";
const BASE = "https://gitlab.com/api/v4";
/** One task calling as fast as it is let: four calls a second. */
const TASK_CALLS_A_SECOND = 4;
/** A watch round reads this many times, and each computer looks every 30 seconds. */
const ROUND_COST = 25;
/** A deploy in a crewmate's shell calls this many times at the start of each minute, outside the app. */
const DEPLOY_CALLS = 5;
const START = Date.parse("2026-12-29T00:00:00Z");

type Throttle = { name: string; limit: number; period: number; count: number; startedAt: number };
type Windows = "aligned" | "from the first call";

function gitlabCom(windows: Windows, now: () => number) {
  let throttles: Throttle[] = [
    {
      name: "burst_traffic_per_user_free_plan",
      limit: 100,
      period: MINUTE,
      count: 0,
      startedAt: 0,
    },
    {
      name: "sustained_traffic_per_user_free_plan",
      limit: 5000,
      period: HOUR,
      count: 0,
      startedAt: 0,
    },
  ];
  /** The highest count each window of each limit reached, by the window's start. */
  const highest = new Map<string, number>();
  let refused = 0;
  let lastNamed = "";
  const call = (): Headers => {
    const at = now();
    for (const throttle of throttles) {
      const begins =
        windows === "aligned"
          ? Math.floor(at / throttle.period) * throttle.period
          : at >= throttle.startedAt + throttle.period
            ? at
            : throttle.startedAt;
      if (begins !== throttle.startedAt) Object.assign(throttle, { startedAt: begins, count: 0 });
      throttle.count += 1;
      const key = `${throttle.name} ${begins}`;
      highest.set(key, Math.max(highest.get(key) ?? 0, throttle.count));
    }
    if (throttles.some((throttle) => throttle.count > throttle.limit)) refused += 1;
    const named = throttles.reduce((fewest, throttle) =>
      throttle.limit - throttle.count < fewest.limit - fewest.count ? throttle : fewest,
    );
    const resetAt = named.startedAt + named.period;
    lastNamed = named.name;
    return new Headers({
      "RateLimit-Name": named.name,
      "RateLimit-Limit": String(Math.ceil((named.limit * MINUTE) / named.period)),
      "RateLimit-Observed": String(named.count),
      "RateLimit-Remaining": String(Math.max(0, named.limit - named.count)),
      "RateLimit-Reset": String(Math.floor(resetAt / SECOND)),
    });
  };
  return {
    call,
    refused: () => refused,
    /** The limit the newest answer named. */
    named: () => lastNamed,
    /**
     * The account moves to Premium: from GitLab.com's page of its limits, 1,250 a minute and
     * 15,000 an hour, named as the Free plan's are with the plan's own name.
     */
    upgrade() {
      throttles = [
        {
          name: "burst_traffic_per_user_premium_plan",
          limit: 1250,
          period: MINUTE,
          count: 0,
          startedAt: 0,
        },
        {
          name: "sustained_traffic_per_user_premium_plan",
          limit: 15_000,
          period: HOUR,
          count: 0,
          startedAt: 0,
        },
      ];
    },
    /** Each window's highest count of the named limit, oldest first. */
    highest: (name: string) =>
      [...highest]
        .filter(([key]) => key.startsWith(`${name} `))
        .map(([key, count]) => ({
          from: Number(key.split(" ")[1]),
          count,
        })),
  };
}

/** One computer's app on the sign-in: its share of calls, its watch rounds and one task. */
function computer(host: ReturnType<typeof gitlabCom>, now: () => number) {
  const calls = new HostCalls({ now, log: () => {} });
  const gate = new WatchGate(calls);
  const send = calls.hearing(
    "gitlab",
    () => SIGN_IN,
    BASE,
    (async () => new Response("[]", { headers: host.call() })) as typeof fetch,
  );
  const share = calls.share(() => SIGN_IN);
  let rounds = 0;
  const held = new Map<string, number>();
  return {
    rounds: () => rounds,
    /** How many times a task was held, by the task. */
    held: (caller = "task-1") => held.get(caller) ?? 0,
    async look() {
      if (!gate.joinsRound(SIGN_IN, now())) return;
      rounds += 1;
      for (let read = 0; read < ROUND_COST; read++)
        await forRound(() => send(`${BASE}/projects/7/pipelines?ref=main`));
    },
    async task(callsASecond = TASK_CALLS_A_SECOND, caller = "task-1") {
      for (let call = 0; call < callsASecond; call++) {
        let ended: () => void;
        try {
          ended = share.admit({
            caller,
            method: "GET",
            path: "/projects/7/merge_requests/1",
            place: "GitLab",
          });
        } catch (caught) {
          if (caught instanceof CallsHeld) {
            held.set(caller, (held.get(caller) ?? 0) + 1);
            return;
          }
          throw caught;
        }
        await send(`${BASE}/projects/7/merge_requests/1`);
        ended();
      }
    },
  };
}

/** Stretches, in seconds from the start, in which no computer calls, as when every computer on the sign-in sleeps. */
type Quiet = { from: number; to: number }[];

async function run(windows: Windows, computers: number, hours: number, quiet: Quiet = []) {
  let now = START;
  const host = gitlabCom(windows, () => now);
  const apps = Array.from({ length: computers }, () => computer(host, () => now));
  let refusedBefore = 0;
  for (let second = 0; second < hours * 3600; second++) {
    now = START + second * SECOND;
    // Every hour after the first: by then the app has heard the hour's limit named.
    if (second === 3600) refusedBefore = host.refused();
    if (second % 60 === 0) for (let call = 0; call < DEPLOY_CALLS; call++) host.call();
    if (quiet.some(({ from, to }) => second >= from && second < to)) continue;
    for (const [index, app] of apps.entries()) {
      // Each computer's rest clock looks every 30 seconds, at its own moment.
      if (second % 30 === (index * 7) % 30) await app.look();
      await app.task();
    }
  }
  return { host, apps, refusedAfterFirstHour: host.refused() - refusedBefore };
}

describe.each(["aligned", "from the first call"] as const)("GitLab.com's windows %s", (windows) => {
  it.each([1, 2])(
    "keeps %d computer(s) on one sign-in under the minute's limit and the hour's, with room for a deploy",
    async (computers) => {
      const { host, apps, refusedAfterFirstHour } = await run(windows, computers, 3);
      const minutes = host.highest("burst_traffic_per_user_free_plan");
      const hours = host.highest("sustained_traffic_per_user_free_plan");
      // No minute passes GitLab's 100, the deploy's own five calls included. The first is left
      // out: computers that start in the same second each send a first round before any round's
      // cost is known.
      for (const { from, count } of minutes.slice(1))
        expect(count, `the minute from ${new Date(from).toISOString()}`).toBeLessThanOrEqual(100);
      // From the second hour nobody is refused, the deploy included: the app's own calls leave
      // the hour's last tenth, 500 calls, to calls made outside it, such as the deploy's 300.
      expect(refusedAfterFirstHour).toBe(0);
      for (const { count } of hours.slice(1)) {
        expect(count).toBeLessThanOrEqual(4500 + 60 * DEPLOY_CALLS);
        // Nor does it starve itself: the hour is used to at least four fifths.
        expect(count).toBeGreaterThanOrEqual(4000);
      }
      // The watches go on: a round at least every ten minutes on each computer.
      for (const app of apps) expect(app.rounds()).toBeGreaterThanOrEqual(3 * 6);
    },
    120_000,
  );
});

it("keeps the hour's room for a deploy after a quiet stretch across GitLab's clock hour", async () => {
  // GitLab names the hour only once fewer than about 100 of it are left, so after a quiet stretch
  // the app's own reckoning of the hour must keep to GitLab's clock-aligned hours. Here the
  // computer wakes for five seconds at ten past the hour, then sleeps until the next hour begins.
  const quiet = [
    { from: 3600 + 50 * 60, to: 2 * 3600 + 10 * 60 },
    { from: 2 * 3600 + 10 * 60 + 5, to: 3 * 3600 },
  ];
  const { host, refusedAfterFirstHour } = await run("aligned", 1, 4, quiet);
  expect(refusedAfterFirstHour).toBe(0);
  for (const { from, count } of host.highest("sustained_traffic_per_user_free_plan").slice(1))
    expect(count, `the hour from ${new Date(from).toISOString()}`).toBeLessThanOrEqual(
      4500 + 60 * DEPLOY_CALLS,
    );
}, 120_000);

it("keeps the limit GitLab named before once an answer is past it, where it names only the count", async () => {
  let now = START;
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const minute = (observed: number) =>
    new Headers({
      "RateLimit-Name": "burst_traffic_per_user_free_plan",
      "RateLimit-Limit": "100",
      "RateLimit-Observed": String(observed),
      "RateLimit-Remaining": String(Math.max(0, 100 - observed)),
      "RateLimit-Reset": String((START + MINUTE) / SECOND),
    });
  let headers = minute(50);
  const send = calls.hearing(
    "gitlab",
    () => SIGN_IN,
    BASE,
    (async () => new Response("[]", { headers })) as typeof fetch,
  );
  await send(`${BASE}/projects/7`);
  now += SECOND;
  headers = minute(121);
  await send(`${BASE}/projects/7`);
  const share = calls.share(() => SIGN_IN);
  expect(share.left("GET", "/projects/7")).toBe(0);
  expect(() =>
    share.admit({ caller: "task-1", method: "GET", path: "/projects/7", place: "GitLab" }),
  ).toThrow("121 of the 100 calls");
});

it("lets the watches go every 30 seconds again once their rounds are cheap after costly ones", async () => {
  // The pace weighs the dearer of the two newest rounds (docs/forge.md, "The pace of the watches"),
  // so rounds of more than 80 reads slow the watches only while they last.
  let now = START;
  const host = gitlabCom("aligned", () => now);
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const gate = new WatchGate(calls);
  const send = calls.hearing(
    "gitlab",
    () => SIGN_IN,
    BASE,
    (async () => new Response("[]", { headers: host.call() })) as typeof fetch,
  );
  const rounds: number[] = [];
  for (let second = 0; second < 3600; second++) {
    now = START + second * SECOND;
    if (!gate.joinsRound(SIGN_IN, now)) continue;
    rounds.push(second);
    // Rounds of 85 reads for ten minutes, then of 5, with nothing else calling.
    const reads = second < 600 ? 85 : 5;
    for (let read = 0; read < reads; read++)
      await forRound(() => send(`${BASE}/projects/7/pipelines?ref=main`));
  }
  const late = rounds.filter((second) => second >= 1800);
  const gaps = late.slice(1).map((second, index) => second - (late[index] ?? 0));
  expect(gaps.length).toBeGreaterThan(0);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(ROUND_FAST_MS / SECOND);
});

it("stops holding tasks at the Free plan's limits once the account moves to Premium", async () => {
  // A limit an answer shows no longer counts the calls, as the Free plan's after a move to Premium
  // or a limit GitLab's brownout windows turn on for a while and off again, holds no task.
  let now = START;
  const host = gitlabCom("aligned", () => now);
  const app = computer(host, () => now);
  for (let second = 0; second < 3 * 3600; second++) {
    now = START + second * SECOND;
    // By the upgrade the app has heard both Free limits named.
    if (second === 70 * 60) host.upgrade();
    if (second % 30 === 0) await app.look();
    const before = app.held();
    // One task at two calls a second and the rounds come to about 170 a minute and 10,200 an hour:
    // over the Free plan's 100 a minute, under four fifths of Premium's 1,250 and 15,000.
    await app.task(2);
    if (second >= 70 * 60) expect(app.held() - before, `held at ${second} seconds`).toBe(0);
  }
  expect(host.refused()).toBe(0);
}, 120_000);

it("lets the Free plan's hour go with its minute when the account moves to Premium while that hour is named", async () => {
  // A move while the answers name the Free hour, its last hundred calls, is as likely as any: running
  // out of the hour is when an account upgrades. The first Premium answer shows the Free minute no
  // longer counts the calls, and the Free hour was learned beside it, so it goes too, and two tasks
  // and the watches go as they would on Premium (docs/forge.md, "Each host").
  let now = START;
  const host = gitlabCom("aligned", () => now);
  const app = computer(host, () => now);
  let upgradedAt: number | undefined;
  const byHour = new Map<number, { rounds: number; held: number }>();
  for (let second = 0; second < 4 * 3600; second++) {
    now = START + second * SECOND;
    if (upgradedAt === undefined && host.named() === "sustained_traffic_per_user_free_plan") {
      host.upgrade();
      upgradedAt = second;
    }
    const rounds = app.rounds();
    const held = app.held("task-1") + app.held("task-2");
    if (second % 30 === 0) await app.look();
    // One task at two calls a second and the rounds, and after the move a second task once every
    // ten seconds, come to about 180 a minute and 10,600 an hour: under four fifths of Premium's
    // 1,250 and 15,000.
    await app.task(2, "task-1");
    if (upgradedAt !== undefined && second % 10 === 0) await app.task(1, "task-2");
    const hour = Math.floor(second / 3600);
    const tally = byHour.get(hour) ?? { rounds: 0, held: 0 };
    tally.rounds += app.rounds() - rounds;
    tally.held += app.held("task-1") + app.held("task-2") - held;
    byHour.set(hour, tally);
  }
  expect(host.refused()).toBe(0);
  // The Free hour is named in its last hundred calls, so the move falls in the first hour. Until an
  // answer shows the move, that hour holds the tasks and the watches to its end, as it would on Free.
  expect(upgradedAt).toBeLessThan(3600);
  // In every whole hour after the move no task is held and the watches go every 30 seconds.
  for (const hour of [1, 2, 3]) {
    expect(byHour.get(hour)?.held, JSON.stringify([...byHour])).toBe(0);
    expect(byHour.get(hour)?.rounds, JSON.stringify([...byHour])).toBe(HOUR / ROUND_FAST_MS);
  }
}, 120_000);

it("lets a kind of call no answer has named go while a server's files limit is past nine tenths", async () => {
  // GitLab's files limit keeps file reads out of the general API limit, so a kind of call no
  // answer has placed yet may count on either; it goes, and its answer places it, as on any host.
  let now = START;
  const counts = { api: 0, files: 0 };
  const limits = { api: 7200, files: 3600 };
  const names = {
    api: "throttle_authenticated_api",
    files: "throttle_authenticated_files_api",
  } as const;
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const send = calls.hearing("gitlab", () => "gitlab.example.com", BASE, (async (
    input: RequestInfo | URL,
  ) => {
    const limit = String(input).includes("/repository/files/") ? "files" : "api";
    counts[limit] += 1;
    return new Response("[]", {
      headers: new Headers({
        "RateLimit-Name": names[limit],
        "RateLimit-Limit": String(limits[limit] / 60),
        "RateLimit-Observed": String(counts[limit]),
        "RateLimit-Remaining": String(limits[limit] - counts[limit]),
        "RateLimit-Reset": String((START + HOUR) / SECOND),
      }),
    });
  }) as typeof fetch);
  await send(`${BASE}/projects/7/merge_requests/1`);
  // 3,300 file reads: past nine tenths of the files limit's 3,600.
  for (let call = 0; call < 3300; call++) {
    now += 500;
    await send(`${BASE}/projects/7/repository/files/README.md/raw?ref=main`);
  }
  const share = calls.share(() => "gitlab.example.com");
  const path = "/projects/7/pipelines";
  expect(share.left("GET", path)).toBeUndefined();
  share.admit({ caller: "task-1", method: "GET", path, place: "GitLab" })();
  await send(`${BASE}${path}`);
  expect(share.left("GET", path)).toBe(7200 - 2);
  share.admit({ caller: "task-1", method: "GET", path, place: "GitLab" })();
});

it("holds no call for a server's limit that does not count it", async () => {
  // On a GitLab server with its files limit on, a files API call is left out of the general API
  // limit (`throttle_authenticated_api?` in GitLab's `rack_attack/request.rb`), so 3,480 other calls
  // and 3,000 file reads leave 3,720 of the API's 7,200 an hour for its calls.
  let now = START;
  const counts = { api: 0, files: 0 };
  const limits = { api: 7200, files: 3600 };
  const names = {
    api: "throttle_authenticated_api",
    files: "throttle_authenticated_files_api",
  } as const;
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const send = calls.hearing("gitlab", () => "gitlab.example.com", BASE, (async (
    input: RequestInfo | URL,
  ) => {
    const limit = String(input).includes("/repository/files/") ? "files" : "api";
    counts[limit] += 1;
    return new Response("[]", {
      headers: new Headers({
        "RateLimit-Name": names[limit],
        "RateLimit-Limit": String(limits[limit] / 60),
        "RateLimit-Observed": String(counts[limit]),
        "RateLimit-Remaining": String(limits[limit] - counts[limit]),
        "RateLimit-Reset": String((START + HOUR) / SECOND),
      }),
    });
  }) as typeof fetch);
  for (let call = 0; call < 3480; call++) {
    now += 500;
    await send(`${BASE}/projects/7/merge_requests/${call}`);
  }
  for (let call = 0; call < 3000; call++) {
    now += 500;
    await send(`${BASE}/projects/7/repository/files/README.md/raw?ref=main`);
  }
  const share = calls.share(() => "gitlab.example.com");
  expect(share.left("GET", "/projects/7/merge_requests/1")).toBe(7200 - 3480);
  expect(share.left("GET", "/projects/7/repository/files/README.md/raw")).toBe(3600 - 3000);
  share.admit({
    caller: "task-1",
    method: "GET",
    path: "/projects/7/merge_requests/1",
    place: "GitLab",
  })();
});
