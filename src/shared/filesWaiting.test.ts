import { expect, it } from "vitest";
import readings from "../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/FilesWaiting.json";
import { type WaitingElsewhere, waitingElsewhereLines } from "./filesWaiting";
import { formatDateTime, formatTime } from "./i18n/format";

type Reading = WaitingElsewhere & { minutesAgo?: number };

// docs/card-authoring.md, "Files that wait elsewhere": both phone kits replay these readings in the same words.
it("says what waits on another device in the words both phone kits say", () => {
  const now = new Date(2026, 9, 14, 15, 30).getTime();
  const clock = { hour: "numeric", minute: "2-digit" } as const;
  for (const { name, waiting, lines } of readings) {
    const entries = (waiting as Reading[]).map(({ minutesAgo, ...one }) =>
      minutesAgo === undefined ? one : { ...one, heardAt: now - minutesAgo * 60_000 },
    );
    const at = entries.find((one) => one.heardAt !== undefined)?.heardAt ?? now;
    const when =
      now - at < 86_400_000
        ? formatTime(at, clock)
        : formatDateTime(at, { month: "short", day: "numeric", ...clock });
    const said = waitingElsewhereLines(entries, { page: "phone", device: "phone-1" }, now);
    expect(
      said.map(({ words, filesOnly }) => ({ words, filesOnly })),
      name,
    ).toEqual(lines.map((line) => ({ ...line, words: line.words.replace("{when}", when) })));
  }
});
