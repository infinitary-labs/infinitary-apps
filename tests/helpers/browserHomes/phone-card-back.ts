import type { HomeRead } from "../browserFreshHome";
import { TASK_ID, asked as threads } from "./phone-layout";

export { default } from "./phone-layout";

/** Also the crewmate's record, which the card's back reads while its author works. */
export const asked: HomeRead[] = [...threads, ["inf:tasks:detail", [TASK_ID]]];
