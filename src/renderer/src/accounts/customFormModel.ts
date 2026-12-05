import {
  type CustomApiView,
  type CustomCapabilityProfile,
  type CustomStatedReasoning,
  customDefaultCacheRetention,
  customExactProfile,
} from "@shared/customApi";
import type { PriceText } from "./CustomModelPrice";

export type RowState = "run" | "ok" | "bad";
export type FormModel = {
  id: string;
  context: number;
  output: number;
  uiId: string;
  state?: RowState;
  /**
   * A check that still stands saw it reason with no reasoning setting sent.
   * Dropped once the line or the connection's checked settings change.
   */
  reasonsOnItsOwn?: boolean;
  /** Its check that counts is the first mate's computer's; shown only while the line is Checked. */
  checkedOnHome?: boolean;
  reasoningProfile?: string;
  reasoningChoice?: "find" | "own";
  statedReasoning?: CustomStatedReasoning;
  /** A person chose this line's profile, or it was saved: an exact ID match never replaces it. */
  profileChosen?: boolean;
  cacheRetention?: "none" | "short" | "long";
  name?: string;
  prices?: PriceText;
};
/** A line nobody chose a profile for takes its exact catalog match, or none. */
export function withExactProfile(
  row: FormModel,
  protocol: CustomApiView["protocol"],
  profiles: readonly CustomCapabilityProfile[],
): FormModel {
  if (row.profileChosen) return row;
  const pick = customExactProfile(profiles, protocol, row.id);
  if (pick === row.reasoningProfile) return row;
  return { ...row, reasoningProfile: pick, cacheRetention: customDefaultCacheRetention(protocol) };
}
