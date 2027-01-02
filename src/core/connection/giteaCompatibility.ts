import { contractChange, listsChange } from "./contractChanges";

/**
 * Projects Gitea away for views predating `gitea-sign-in`: repos map to plain `git`,
 * and Gitea rows/chips are omitted from Integrations, Forges, and paired-computer sign-ins.
 */
export const GITEA_SIGN_IN = contractChange("gitea-sign-in");

const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isGitea = (e: unknown) =>
  rec(e) && (e.kind === "gitea" || (rec(e.server) && e.server.kind === "gitea"));
const projectFor = (p: unknown) =>
  rec(p) && rec(p.host) && p.host.kind === "gitea" ? { ...p, host: { ...p.host, kind: "git" } } : p;

function snapshotFor(view: unknown): unknown {
  if (!rec(view) || !Array.isArray(view.integrations)) return view;
  const keep = (rows: unknown[]) => rows.filter((r) => !(rec(r) && r.kind === "gitea"));
  return {
    ...view,
    integrations: keep(view.integrations),
    ...(Array.isArray(view.addable) ? { addable: keep(view.addable) } : {}),
  };
}

function forgesFor(view: unknown): unknown {
  if (!rec(view)) return view;
  const next: Record<string, unknown> = { ...view };
  for (const key of ["signIns", "hosts", "servers"] as const)
    if (Array.isArray(view[key])) next[key] = view[key].filter((e) => !isGitea(e));
  return next;
}

const devicesFor = (view: unknown): unknown =>
  Array.isArray(view)
    ? view.map((d) =>
        rec(d) && rec(d.signIns) && rec(d.signIns.forges)
          ? { ...d, signIns: { ...d.signIns, forges: forgesFor(d.signIns.forges) } }
          : d,
      )
    : view;

const READS: Record<string, (value: unknown) => unknown> = {
  "inf:repos:list": (v) => (Array.isArray(v) ? v.map(projectFor) : v),
  "inf:repos:configure": projectFor,
  "inf:repos:apply-file-settings": projectFor,
  "inf:devices:runs-on": projectFor,
  "inf:repos:setup": (v) => (rec(v) ? { ...v, repo: projectFor(v.repo) } : v),
  "inf:forges:list": forgesFor,
  "inf:forges:cancel": forgesFor,
  "inf:forges:commit-identity": forgesFor,
  "inf:forges:sign-out": forgesFor,
  "inf:devices:sign-ins": devicesFor,
};

const PUSHES: Record<string, (payload: unknown) => unknown> = {
  "inf:integrations": snapshotFor,
  "inf:forges": forgesFor,
  "inf:devices:sign-ins": devicesFor,
};

export function giteaFor(
  ch: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (listsChange(changes, GITEA_SIGN_IN)) return value;
  if (ch.startsWith("inf:integrations:"))
    return rec(value) && "view" in value
      ? { ...value, view: snapshotFor(value.view) }
      : snapshotFor(value);
  return READS[ch]?.(value) ?? value;
}

export function giteaPushFor(frame: string, channel: string): string {
  const project = PUSHES[channel];
  if (!project) return frame;
  const pushed = JSON.parse(frame) as { payload?: unknown };
  return JSON.stringify({ ...pushed, payload: project(pushed.payload) });
}
