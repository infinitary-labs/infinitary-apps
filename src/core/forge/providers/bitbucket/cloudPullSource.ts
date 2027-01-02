import type { ForgeChange } from "../../forge";

export type CloudRequestRef = {
  branch?: { name?: string };
  commit?: { hash?: string } | null;
  repository?: { full_name?: string; uuid?: string } | null;
};

export function cloudPushSource(source?: CloudRequestRef): Pick<ForgeChange, "headPushRepo"> {
  const headPushRepo = source?.repository?.full_name;
  return headPushRepo ? { headPushRepo } : {};
}
