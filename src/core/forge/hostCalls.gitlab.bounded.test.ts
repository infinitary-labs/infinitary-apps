import { expect, it } from "vitest";
import { CallsHeld, forRound, HostCalls } from "./hostCalls";

/**
 * Bounded check of how the app counts GitLab.com's two limits on one sign-in
 * (Dec 29, 2026: its calls held the sign-in past GitLab's minute limit and at
 * the hour's all day; docs/forge.md, "Sharing the calls that are left"). Each
 * of GitLab's answers names only the limit with the fewest calls left
 * (`Gitlab::Middleware::RackAttackHeaders`), so the app must count the other
 * limit from what that answer shows:
 *
 * 1. Every computer's calls the host's answers have shown count on both
 *    limits: the app never takes more to be left on either than those calls
 *    leave.
 * 2. No task's call goes once either limit's calls, as the answers have shown
 *    them, reach nine tenths of it.
 *
 * A call another computer makes is shown once a later answer in the same
 * window names its count: the minute's count names it on both limits, since
 * the minute lies inside the hour; the hour's count on the hour alone.
 *
 * Every case: a limit of 4 calls a minute and 9 every three minutes, both
 * heard named before, and four calls already in the hour, then every order of
 * ten events from its second minute - a task's call,
 * another computer's call the app does not hear, and twenty seconds passing -
 * run on the real class through its own fetch. The expected answers are
 * worked out from the events alone.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const LIMITS = [
  { name: "burst", limit: 4, period: MINUTE, ceiling: 3 },
  { name: "sustained", limit: 9, period: 3 * MINUTE, ceiling: 8 },
] as const;
const EVENTS = ["task", "other", "20 seconds"] as const;
type Event = (typeof EVENTS)[number];
const STEPS = 10;
const ORDERS = EVENTS.length ** STEPS;
/** The start of a three-minute window, so both limits' windows begin with the events. */
const START = Date.parse("2026-12-29T00:00:00Z");
const PATH = "/projects/7/merge_requests/1";

const orderOf = (index: number): Event[] =>
  Array.from(
    { length: STEPS },
    (_, step) => EVENTS[Math.floor(index / EVENTS.length ** step) % EVENTS.length] ?? "task",
  );

type Count = { from: number; count: number; unseen: number };

async function run(order: Event[]): Promise<string | undefined> {
  let now = START;
  const counts: Count[] = LIMITS.map(() => ({ from: 0, count: 0, unseen: 0 }));
  /** Brings each limit's window to `now`, as GitLab's clock-aligned counters do. */
  const roll = () =>
    LIMITS.forEach(({ period }, index) => {
      const from = Math.floor(now / period) * period;
      if (counts[index]?.from !== from) counts[index] = { from, count: 0, unseen: 0 };
    });
  const other = () => {
    roll();
    for (const count of counts) {
      count.count += 1;
      count.unseen += 1;
    }
  };
  const answer = (): Headers => {
    roll();
    for (const count of counts) count.count += 1;
    const left = LIMITS.map(({ limit }, index) => limit - (counts[index]?.count ?? 0));
    const named = left[0] !== undefined && left[1] !== undefined && left[1] < left[0] ? 1 : 0;
    const limit = LIMITS[named];
    const count = counts[named];
    if (!limit || !count) throw new Error("no limit");
    // The minute's count shows the other computers' calls on both limits; the hour's on its own.
    const shown = count.unseen;
    if (named === 0) for (const each of counts) each.unseen -= Math.min(each.unseen, shown);
    count.unseen = 0;
    return new Headers({
      "RateLimit-Name": limit.name,
      "RateLimit-Limit": String(Math.ceil((limit.limit * MINUTE) / limit.period)),
      "RateLimit-Observed": String(count.count),
      "RateLimit-Remaining": String(Math.max(0, limit.limit - count.count)),
      "RateLimit-Reset": String((count.from + limit.period) / SECOND),
    });
  };
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const send = calls.hearing(
    "gitlab",
    () => "gitlab.com",
    "",
    (async () => new Response("[]", { headers: answer() })) as typeof fetch,
  );
  const share = calls.share(() => "gitlab.com");

  // Before the events the app has heard both limits named, as a running app has:
  // the minute's while it had the fewest left, then the hour's, in earlier windows.
  now = START - 330 * SECOND;
  other();
  other();
  await send(PATH);
  now = START - 170 * SECOND;
  for (let call = 0; call < 6; call++) other();
  now = START - 110 * SECOND;
  await send(PATH);
  // The events' hour already holds four calls, three of them another computer's that a minute's count showed.
  now = START + 10 * SECOND;
  for (let call = 0; call < 3; call++) other();
  await send(PATH);
  now = START + MINUTE;

  for (const [step, event] of order.entries()) {
    const at = order.slice(0, step + 1).join(" | ");
    if (event === "20 seconds") {
      now += 20 * SECOND;
      continue;
    }
    if (event === "other") {
      other();
      continue;
    }
    roll();
    const shown = LIMITS.map((_, index) => {
      const count = counts[index];
      return count ? count.count - count.unseen : 0;
    });
    const left = share.left("GET", PATH);
    const fewest = Math.min(...LIMITS.map(({ limit }, index) => limit - (shown[index] ?? 0)));
    if (left !== undefined && left > Math.max(0, fewest))
      return `took ${left} calls to be left where the answers show ${fewest}: ${at}`;
    let went = true;
    try {
      share.admit({ caller: "task-1", method: "GET", path: PATH, place: "GitLab" })();
    } catch (caught) {
      if (!(caught instanceof CallsHeld)) throw caught;
      went = false;
    }
    const past = LIMITS.find(({ ceiling }, index) => (shown[index] ?? 0) >= ceiling);
    if (went && past) return `a task's call went past nine tenths of the ${past.name} limit: ${at}`;
    if (went) await send(PATH);
  }
  return undefined;
}

it("counts every computer's calls on both of GitLab's limits, and holds tasks at nine tenths of either, in every order of ten events", async () => {
  let runs = 0;
  let broken: string | undefined;
  for (let index = 0; index < ORDERS && !broken; index++) {
    broken = await run(orderOf(index));
    runs += 1;
  }
  expect(broken).toBeUndefined();
  expect(runs).toBe(59_049);
});

/**
 * Bounded check of a GitLab server whose two limits count different calls, as
 * its files limit keeps file reads out of the general API limit
 * (`throttle_authenticated_api?` in GitLab's `rack_attack/request.rb`):
 *
 * 3. A call counts on the limits that count it and on no other: the calls the
 *    app takes to be left for a kind of call are exactly what that kind's own
 *    limit's answers have shown, and no task's call goes once its own limit's
 *    shown calls reach nine tenths of it.
 *
 * Every case: an API limit of 6 every three minutes and a files limit of 4 a
 * minute, both heard named before, then every order of eight events - a task's
 * API call, a task's file read, another computer's API call the app does not
 * hear, and twenty seconds passing - run on the real class through its own
 * fetch. The expected answers are worked out from the events alone.
 */
const KINDS = [
  { name: "throttle_authenticated_api", limit: 6, period: 3 * MINUTE, ceiling: 5, path: PATH },
  {
    name: "throttle_authenticated_files_api",
    limit: 4,
    period: MINUTE,
    ceiling: 3,
    path: "/projects/7/repository/files/README.md/raw",
  },
] as const;
const KIND_EVENTS = ["api", "file", "other", "20 seconds"] as const;
type KindEvent = (typeof KIND_EVENTS)[number];
const KIND_STEPS = 8;

async function runKinds(order: KindEvent[]): Promise<string | undefined> {
  let now = START;
  const counts = KINDS.map(() => ({ from: 0, count: 0, unseen: 0 }));
  const roll = () =>
    KINDS.forEach(({ period }, index) => {
      const from = Math.floor(now / period) * period;
      if (counts[index]?.from !== from) counts[index] = { from, count: 0, unseen: 0 };
    });
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const send = calls.hearing("gitlab", () => "gitlab.example.com", "", (async (
    input: RequestInfo | URL,
  ) => {
    roll();
    const kind = String(input) === PATH ? 0 : 1;
    const { name, limit, period } = KINDS[kind] ?? KINDS[0];
    const count = counts[kind];
    if (!count) throw new Error("no count");
    count.count += 1;
    count.unseen = 0;
    return new Response("[]", {
      headers: new Headers({
        "RateLimit-Name": name,
        "RateLimit-Limit": String(Math.ceil((limit * MINUTE) / period)),
        "RateLimit-Observed": String(count.count),
        "RateLimit-Remaining": String(Math.max(0, limit - count.count)),
        "RateLimit-Reset": String((count.from + period) / SECOND),
      }),
    });
  }) as typeof fetch);
  const share = calls.share(() => "gitlab.example.com");
  // Both limits were named before, in earlier windows of each.
  now = START - 3 * MINUTE;
  await send(KINDS[0].path);
  await send(KINDS[1].path);
  now = START;

  for (const [step, event] of order.entries()) {
    const at = order.slice(0, step + 1).join(" | ");
    if (event === "20 seconds") {
      now += 20 * SECOND;
      continue;
    }
    roll();
    if (event === "other") {
      const count = counts[0];
      if (count) {
        count.count += 1;
        count.unseen += 1;
      }
      continue;
    }
    const kind = event === "api" ? 0 : 1;
    for (const [index, { limit, path, name }] of KINDS.entries()) {
      const count = counts[index];
      const shown = count ? count.count - count.unseen : 0;
      const left = share.left("GET", path);
      if (left !== Math.max(0, limit - shown))
        return `took ${left} calls to be left on ${name} where its answers show ${limit - shown}: ${at}`;
    }
    const { path, ceiling, name } = KINDS[kind] ?? KINDS[0];
    let went = true;
    try {
      share.admit({ caller: "task-1", method: "GET", path, place: "GitLab" })();
    } catch (caught) {
      if (!(caught instanceof CallsHeld)) throw caught;
      went = false;
    }
    const count = counts[kind];
    const shown = count ? count.count - count.unseen : 0;
    if (went && shown >= ceiling) return `a task's call went past nine tenths of ${name}: ${at}`;
    if (went) await send(path);
  }
  return undefined;
}

it("counts each call only on the limits that count it, where a server's limits count different calls, in every order of eight events", async () => {
  const orders = KIND_EVENTS.length ** KIND_STEPS;
  let runs = 0;
  let broken: string | undefined;
  for (let index = 0; index < orders && !broken; index++) {
    const order = Array.from(
      { length: KIND_STEPS },
      (_, step) =>
        KIND_EVENTS[Math.floor(index / KIND_EVENTS.length ** step) % KIND_EVENTS.length] ?? "api",
    );
    broken = await runKinds(order);
    runs += 1;
  }
  expect(broken).toBeUndefined();
  expect(runs).toBe(65_536);
});

/**
 * Bounded check of what a watch round is taken to cost on GitLab's minute
 * (docs/forge.md, "The pace of the watches"):
 *
 * 4. The cost the pace weighs is the dearer of the two newest rounds, whether
 *    or not the minute's window those rounds read in is still open.
 *
 * Every case: a minute's limit of 10, then every order of six events - a
 * round of 1 read, a round of 9, a round of 9 whose last 4 reads fall in the
 * next minute, a round of 1 begun just before the minute ends, with a task's
 * call before the minute passes, whose read falls in the next, a task's call
 * and a minute passing - run on the real class through its own fetch.
 */
const ROUND_EVENTS = [
  "round of 1",
  "round of 9",
  "round of 9 across a minute",
  "round of 1 in the next minute",
  "a task's call",
  "a minute",
] as const;
const STEPS_OF_ROUNDS = 6;
type RoundEvent = (typeof ROUND_EVENTS)[number];

async function runRounds(order: RoundEvent[]): Promise<string | undefined> {
  let now = START;
  let window = { from: START, count: 0 };
  const calls = new HostCalls({ now: () => now, log: () => {} });
  const send = calls.hearing("gitlab", () => "gitlab.com", "", (async () => {
    const from = Math.floor(now / MINUTE) * MINUTE;
    if (window.from !== from) window = { from, count: 0 };
    window.count += 1;
    return new Response("[]", {
      headers: new Headers({
        "RateLimit-Name": "burst",
        "RateLimit-Limit": "10",
        "RateLimit-Observed": String(window.count),
        "RateLimit-Remaining": String(Math.max(0, 10 - window.count)),
        "RateLimit-Reset": String((from + MINUTE) / SECOND),
      }),
    });
  }) as typeof fetch);
  const costs: number[] = [];
  for (const [step, event] of order.entries()) {
    const at = order.slice(0, step + 1).join(" | ");
    if (event === "a minute") now += MINUTE;
    else if (event === "a task's call") await send(PATH);
    else {
      const reads = event === "round of 1" || event === "round of 1 in the next minute" ? 1 : 9;
      calls.roundStarted("gitlab.com");
      if (event === "round of 1 in the next minute") {
        await send(PATH);
        now += MINUTE;
      }
      for (let read = 0; read < reads; read++) {
        if (event === "round of 9 across a minute" && read === 5) now += MINUTE;
        await forRound(() => send(PATH));
      }
      costs.push(reads);
    }
    const weighed = calls.roundLimits("gitlab.com").map(({ cost }) => cost);
    const expected = costs.length === 0 ? [] : [Math.max(...costs.slice(-2))];
    if (weighed.join() !== expected.join())
      return `weighed rounds at ${weighed.join() || "nothing"} where the two newest cost ${costs.slice(-2).join(" and ") || "nothing"}: ${at}`;
  }
  return undefined;
}

it("weighs the dearer of the two newest rounds on GitLab's minute, in every order of six events", async () => {
  const orders = ROUND_EVENTS.length ** STEPS_OF_ROUNDS;
  let runs = 0;
  let broken: string | undefined;
  for (let index = 0; index < orders && !broken; index++) {
    const order = Array.from(
      { length: STEPS_OF_ROUNDS },
      (_, step) =>
        ROUND_EVENTS[Math.floor(index / ROUND_EVENTS.length ** step) % ROUND_EVENTS.length] ??
        "a minute",
    );
    broken = await runRounds(order);
    runs += 1;
  }
  expect(broken).toBeUndefined();
  expect(runs).toBe(46_656);
});
