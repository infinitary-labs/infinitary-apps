import type { ReplayCard } from "../calls.ts";

export default {
  title: "Keep crew logs for longer",
  body: "<p>Logs are deleted after 30 days. Two questions last week needed older ones. Keeping 90 days takes 4 GB.</p>",
  actions: [
    { id: "ninety", label: "Keep 90 days", default: true },
    { id: "leave-logs", label: "Leave it at 30 days", declines: true },
  ],
} satisfies ReplayCard;
