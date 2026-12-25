import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { errorLine } from "./github-errors.ts";

/**
 * Compares which jobs a stand-in run ran (ci.yml, "Job order"; docs/testing.md,
 * "The job order stand-ins") with the list its kind must run: each listed job
 * passes, each listed failure fails, and every other job skips. Plain Node.
 */
export function jobOrderProblems(
  results: Record<string, { result: string }>,
  mustRun: readonly string[],
  mustFail: readonly string[] = [],
): string[] {
  const expected = (id: string) =>
    mustFail.includes(id) ? "failure" : mustRun.includes(id) ? "success" : "skipped";
  const said = (result: string) =>
    ({ success: "ran", failure: "failed", skipped: "was skipped" })[result] ?? `ended ${result}`;
  return [...new Set([...Object.keys(results), ...mustRun, ...mustFail])].flatMap((id) => {
    const result = results[id]?.result;
    if (result === undefined) return [`${id} is listed, and the workflow has no such job`];
    if (result === expected(id)) return [];
    const should = { success: "run", failure: "fail", skipped: "be skipped" }[expected(id)];
    return [`${id} ${said(result)}, and it must ${should}`];
  });
}

const words = (text: string | undefined) => (text ?? "").split(/\s+/).filter(Boolean);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { KIND = "run", RESULTS = "", MUST_RUN, MUST_FAIL } = process.env;
  const problems = RESULTS
    ? jobOrderProblems(JSON.parse(RESULTS), words(MUST_RUN), words(MUST_FAIL))
    : ["the stand-in reported no results"];
  for (const problem of problems)
    console.error(errorLine(`${KIND}: ${problem}`, { title: "Job order" }));
  if (problems.length > 0) process.exit(1);
  console.log(`${KIND}: every job ran, failed or was skipped as its list says.`);
}
