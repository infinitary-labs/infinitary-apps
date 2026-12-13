import type { StageGreetingStarterId } from "@shared/stageGreeting";
import type { GateChoice } from "./firstRunGateWords";

const paths = {
  here: "M4 5h16v11H4z M2 19h20",
  another: "M3 4h18v7H3z M6 7.5h.5 M12 11v6 M5 17h14 M5 15v4 M19 15v4",
  running:
    "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  build: "M12 2 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10",
  folder: "M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z",
  clone:
    "M6 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6 M6 9v12 M18 15a3 3 0 1 0 0 6 3 3 0 1 0 0-6 M18 15V9q0-3-3-3h-2",
  find: "M10 3a7 7 0 1 0 0 14 7 7 0 1 0 0-14 M15 15l6 6",
};

export function LaunchIcon({ action }: { action: GateChoice | StageGreetingStarterId }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[action]} />
    </svg>
  );
}
