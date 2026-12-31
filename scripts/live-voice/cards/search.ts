import type { ReplayCard } from "../calls.ts";

export default {
  title: "Search old tasks faster",
  body: "<p>Search reads every closed task each time. An index makes it answer at once and takes 200 MB of disk.</p>",
  actions: [
    { id: "build", label: "Build the index", default: true },
    { id: "keep", label: "Keep the search as it is", declines: true },
  ],
} satisfies ReplayCard;
