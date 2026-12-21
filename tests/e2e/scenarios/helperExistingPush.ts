import { browserShellMessages } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

export const READY_TO_PUSH = "Check out the reader task";

export const PUSH_EXISTING = "Update the reader task's existing branch";

export const PUSH_READINGS = "The helper checked its existing branch";

function pushScript(out: string): string {
  const quoted = `'${out.replaceAll("'", "'\\''")}'`;
  return [
    "set -eu",
    "branch=$(git branch --show-current)",
    'ref="refs/heads/$branch"',
    'remote=$(git config --get "branch.$branch.remote" || printf origin)',
    "{",
    'printf "route=%s\\n" "$(git ls-remote --get-url "$remote")"',
    'printf "branch=%s\\n" "$branch"',
    'printf "\\nCheck the index before reading.\\n" >> README.md',
    'git -c user.name=Contributor -c user.email=contributor@example.test commit -am "Update reading notes"',
    "update=$(git rev-parse HEAD)",
    'printf "update=%s\\n" "$update"',
    'git push --porcelain "$remote" "HEAD:$ref"',
    'git ls-remote "$remote" "$ref"',
    'printf "\\nRecord missing sections in the review.\\n" >> README.md',
    'git -c user.name=Contributor -c user.email=contributor@example.test commit -a --amend -m "Clarify reading notes"',
    "replacement=$(git rev-parse HEAD)",
    'printf "replacement=%s\\n" "$replacement"',
    'git push --porcelain --force-with-lease="$ref:$update" "$remote" "HEAD:$ref"',
    'if git push --porcelain --force-with-lease="$ref:$update" "$remote" "HEAD^:$ref"; then exit 1; fi',
    'git ls-remote "$remote" "$ref"',
    `} > ${quoted} 2>&1`,
  ].join("\n");
}

export function helperExistingPush(out: string): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream) return undefined;
      const messages = providerMessages(body);
      const steer = messages.findLastIndex(
        (message) => message.role === "user" && message.text.includes(PUSH_EXISTING),
      );
      if (steer < 0) {
        if (
          !messages.some(
            (message) => message.role === "user" && message.text.includes(READY_TO_PUSH),
          )
        )
          return undefined;
        if (calledTool(body, "report")) return { text: "done" };
        return { calls: [{ name: "report", args: { text: READY_TO_PUSH } }] };
      }
      const { readings, pending } = browserShellMessages(messages);
      if (pending) return { text: "" };
      const results = readings.slice(steer + 1).filter((message) => message.role === "tool");
      if (results.length === 0)
        return { calls: [{ name: "bash", args: { command: pushScript(out) } }] };
      if (results.length === 1)
        return { calls: [{ name: "report", args: { text: PUSH_READINGS } }] };
      return { text: "done" };
    };
}
