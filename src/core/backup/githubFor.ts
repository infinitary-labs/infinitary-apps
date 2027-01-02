import { GITHUB_COM } from "@shared/forge";
import type { HomeForges } from "../forge/homeForges";
import { ShareGitHub } from "../listings/shareGitHub";

/** The app's GitHub sign-in as the backup's repository client, or nothing while signed out. */
export function backupGitHub(
  forges: Pick<HomeForges, "signIns" | "accountForge">,
): () => ShareGitHub | undefined {
  return () => {
    const api = forges.signIns.isSignedIn(GITHUB_COM)
      ? forges.accountForge(GITHUB_COM).api
      : undefined;
    return api ? new ShareGitHub(api) : undefined;
  };
}
