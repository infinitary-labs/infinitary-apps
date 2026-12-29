/**
 * An earlier app kept a second change for a contribution's own pull request
 * (`docs/forge.md`, "Contributing through an owned fork"); the store joins it
 * into the own change, keeping each newest fact and the order the host first
 * saw each head.
 */
import { expect, it } from "vitest";
import { joinedVersions, type VersionRow } from "./changeStore";

const OPENED = "1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a";
const STORY = "2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b3d5f7a9c";
const READ = "3b5d7f9a1c2e4b6d8f0a1c3e5b7d9f2a4c6e8b0d";
const PUSHED = "4c6e8a0b2d3f5a7c9e1b3d5f7a9c2e4b6d8f0a1c";

const row = (
  change: string,
  seq: number,
  head: string,
  at: number | null,
  facts: { checks?: object; story?: object; consent?: object } = {},
): VersionRow => ({
  change_id: change,
  seq,
  head,
  at,
  checks_json: facts.checks ? JSON.stringify(facts.checks) : null,
  review_json: null,
  story_json: facts.story ? JSON.stringify(facts.story) : null,
  consent_json: facts.consent ? JSON.stringify(facts.consent) : null,
});

const override = (at: number) => ({
  words: "Merge it past the docs check.",
  holds: ["checks"],
  until: "version",
  head: OPENED,
  at,
});

it("keeps the newest of each fact at a head both kept, and dated heads in date order", () => {
  const own = [
    row("own", 1, OPENED, 1_000, {
      checks: {
        state: "green",
        at: 1_000,
        lines: { base: "main", added: 12, deleted: 3, at: 1_000 },
      },
      consent: { override: override(1_000) },
    }),
    row("own", 2, PUSHED, 3_000, { checks: { state: "pending", at: 3_000 } }),
  ];
  const earlier = [
    row("earlier", 1, STORY, null, {
      story: {
        revisions: [{ revision: 1, title: "fix: keep the example current" }],
        published: { revision: 1, state: "confirmed", number: 23 },
      },
    }),
    row("earlier", 2, OPENED, 1_000, {
      checks: {
        state: "pending",
        at: 900,
        lines: { base: "main", added: 14, deleted: 3, at: 2_500 },
      },
      consent: { override: override(2_500) },
    }),
    row("earlier", 3, READ, 2_000, { checks: { state: "red", at: 2_000 } }),
  ];

  const versions = joinedVersions(own, earlier);

  expect(versions.map((version) => [version.head, version.at])).toEqual([
    [STORY, null],
    [OPENED, 1_000],
    [READ, 2_000],
    [PUSHED, 3_000],
  ]);
  const opened = versions[1];
  expect(JSON.parse(opened?.checks_json ?? "null")).toEqual({
    state: "green",
    at: 1_000,
    lines: { base: "main", added: 14, deleted: 3, at: 2_500 },
  });
  expect(JSON.parse(opened?.consent_json ?? "null")).toEqual({ override: override(2_500) });
});

it("keeps an undated head after the head its row kept before it", () => {
  const own = [row("own", 1, OPENED, 1_000), row("own", 2, PUSHED, 4_000)];
  const earlier = [
    row("earlier", 1, OPENED, 1_000),
    row("earlier", 2, STORY, null),
    row("earlier", 3, READ, 3_000),
  ];
  expect(joinedVersions(own, earlier).map((version) => version.head)).toEqual([
    OPENED,
    STORY,
    READ,
    PUSHED,
  ]);
});

it("keeps dated heads in date order when a later write moved a date without renumbering", () => {
  const LATER = "5d7f9b1c3e4a6c8e0b2d4f6a8c1e3b5d7f9a2c4e";
  const own = [row("own", 1, READ, 3_000), row("own", 2, LATER, 2_000)];
  expect(
    joinedVersions(own, [row("earlier", 1, OPENED, 1_000)]).map((version) => version.head),
  ).toEqual([OPENED, LATER, READ]);
});
