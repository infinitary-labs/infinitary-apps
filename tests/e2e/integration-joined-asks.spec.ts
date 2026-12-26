import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const ORCH = "src/core/orchestrator";
const FILES = [
  "src/core/helper/toolCallbacks.test.ts",
  "src/core/integrations/service.test.ts",
  `${ORCH}/callInput.test.ts`,
  `${ORCH}/crewmateCards.test.ts`,
  `${ORCH}/integrationAheadCard.test.ts`,
  `${ORCH}/integrationAsks.reader.test.ts`,
  `${ORCH}/integrationAsks.test.ts`,
  `${ORCH}/joinedAsks.rule.test.ts`,
  `${ORCH}/joinedAsks.test.ts`,
  "src/core/tasks/deliveryWrites.test.ts",
  "src/renderer/src/plugins/frames/frameController.test.ts",
];
type Break = { name: string; file: string; from: string; to: string };
const BREAKS: Break[] = [
  { name: "older-offer", file: `${ORCH}/cardActions.ts`, from: `          ? effect.integration !== "deny" && chosen.declines !== true
          : !gesture.success || gesture.data.remounted || gesture.data.offerId !== card.offerId`, to: `          ? false
          : false` },
  { name: "drew-asks", file: `${ORCH}/cardActions.ts`, from: "!this.core.integrationAsks.drewAsks(", to: "false && !this.core.integrationAsks.drewAsks(" },
  { name: "unticked-runs", file: `${ORCH}/cardWriteAsks.ts`, from: "notAllowed.includes(id)", to: "false" },
  { name: "host-never-joins", file: `${ORCH}/integrationAsks.ts`, from: "card !== undefined && rows < APPROVAL_ROW_LIMIT", to: "card !== undefined && rows < 0" },
  { name: "askers-mixed", file: "src/shared/writeAsk.ts", from: "return a.by === b.by && a.panel?.key === b.panel?.key;", to: "return a.by === b.by || a.panel?.key === b.panel?.key;" },
  { name: "limit-eight", file: "src/shared/writeAsk.ts", from: "APPROVAL_ROW_LIMIT = 250", to: "APPROVAL_ROW_LIMIT = 8" },
  { name: "drops-running", file: "src/shared/writeAsk.ts", from: "sentAt !== undefined && outcome !== undefined", to: "sentAt !== undefined" },
  { name: "change-keeps-old", file: "src/shared/writeAsk.ts", from: "        one === old\n", to: "        one === undefined\n" },
  { name: "standing-yes-skips-change", file: "src/core/integrations/service.ts", from: `"goes" in covered && replaces === undefined ? covered.goes`, to: `"goes" in covered ? covered.goes` },
  { name: "older-home", file: "src/core/helper/integrationsThere.ts", from: "replaces !== undefined && !homeReplaces()", to: "false" },
  { name: "never-folds", file: `${ORCH}/callInput.ts`, from: "LONG_CHARS = 160;\nconst LONG_LINES = 2", to: "LONG_CHARS = 160000;\nconst LONG_LINES = 2000" },
  { name: "opened-drops-reading", file: "src/renderer/src/plugins/frames/frameController.ts", from: "withoutOpenedTexts(answers).length !== of", to: "answers.length !== of" },
  { name: "opened-reaches-agent", file: "src/shared/cardAnswers.ts", from: "return answers.filter((answer) => !answer.name.startsWith(OPENED_TEXT_ANSWER));", to: "return [...answers];" },
  { name: "start-redraws-changed", file: `${ORCH}/integrationAsks.ts`, from: "withoutJoined(open.body) === withoutJoined(next.body)", to: "withoutJoined(open.body) === next.body" },
  { name: "panel-not-told", file: `${ORCH}/integrationAsks.ts`, from: "this.options.panelAskAnswered?.(id, true)", to: "void id" },
  { name: "panel-told-wrong", file: `${ORCH}/integrationAsks.ts`, from: "this.options.panelAskAnswered?.(id, declined)", to: "this.options.panelAskAnswered?.(id, !declined)" },
];

function units(name: string, dir: string, files: string[], env: Record<string, string> = {}) {
  const out = join(dir, `${name}.json`);
  const started = Date.now();
  const run = spawnSync(
    "node_modules/.bin/vitest",
    ["run", "--retry", "0", ...(env.JOINED_ASKS_BOUND ? ["--testTimeout=600000"] : []), "--reporter=json", `--outputFile=${out}`, ...files],
    { env: { ...process.env, ...env }, encoding: "utf8", timeout: 900_000 },
  );
  let failed: string[] = [];
  let total = 0;
  if (existsSync(out)) {
    const read = JSON.parse(readFileSync(out, "utf8")) as {
      numTotalTests: number;
      testResults: { name: string; message?: string; status: string; assertionResults: { fullName: string; status: string; failureMessages: string[] }[] }[];
    };
    total = read.numTotalTests;
    failed = read.testResults.flatMap((file) => [
      ...(file.status === "failed" && file.assertionResults.length === 0 ? [`FILE ${file.name}: ${file.message}`] : []),
      ...file.assertionResults
        .filter((one) => one.status === "failed")
        .map((one) => `${file.name.split("/").at(-1)} > ${one.fullName}\n      ${(one.failureMessages[0] ?? "").slice(0, 400)}`),
    ]);
  }
  const line = `${name}: exit ${run.status}, ${total} tests, ${failed.length} failed, ${Math.round((Date.now() - started) / 1000)} s\n${failed.map((one) => `    ${one}`).join("\n")}\n${total === 0 ? `${run.stdout}\n${run.stderr}`.slice(-3000) : ""}`;
  writeFileSync(join(dir, `${name}.txt`), line);
  console.log(line);
  return { status: run.status, failed: failed.length };
}

test("the shared card's tests catch each break", () => {
  test.setTimeout(3_600_000);
  const dir = test.info().outputPath("evidence");
  mkdirSync(dir, { recursive: true });
  const done = "/tmp/shared-card-breaks-done";
  if (existsSync(done)) return;
  writeFileSync(done, "");
  const wrong: string[] = [];
  if (units("as-built", dir, FILES).status !== 0) wrong.push("as-built failed");
  if (units("rule-bound-3", dir, [`${ORCH}/joinedAsks.rule.test.ts`], { JOINED_ASKS_BOUND: "3" }).status !== 0)
    wrong.push("rule at bound 3 failed");
  for (const one of BREAKS) {
    const source = readFileSync(one.file, "utf8");
    if (source.split(one.from).length !== 2) {
      wrong.push(`${one.name}: its line is not there once`);
      continue;
    }
    try {
      writeFileSync(one.file, source.replace(one.from, () => one.to));
      if (units(`break-${one.name}`, dir, FILES).failed === 0) wrong.push(`${one.name}: nothing failed`);
    } finally {
      writeFileSync(one.file, source);
    }
  }
  if (units("restored", dir, FILES).status !== 0) wrong.push("restored failed");
  expect(wrong).toEqual([]);
});
