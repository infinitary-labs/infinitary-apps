import { expect, it } from "vitest";
import { carriedBy, SentTally } from "./sentTally";

// #1439: a stream of about 10 MB/s to every window went unnamed for days, since nothing counted what
// the home sent its views. The note taken once a minute names each channel, an event by its type,
// largest first, and starts the next minute empty.
it("notes what each channel carried to the views in the minute, largest first, and nothing for a quiet one", () => {
  const tally = new SentTally();
  const reading = JSON.stringify({
    t: "live",
    channel: "inf:computers:resources",
    payload: {
      computers: [
        {
          computerId: null,
          label: "This computer",
          reading: { status: "unknown", reason: "missing" },
        },
      ],
    },
  });
  const writing = {
    type: "firstmate_writing",
    askId: "ask-41",
    text: "The harbour opens at six, and the pilot boat leaves at half past.",
  };
  const words = JSON.stringify({ t: "live", channel: "inf:event", payload: writing });
  for (let round = 0; round < 30; round++) {
    tally.add("nicolau-view", "inf:computers:resources", Buffer.byteLength(reading));
    tally.add("air-view", "inf:computers:resources", Buffer.byteLength(reading));
  }
  tally.add("nicolau-view", carriedBy("inf:event", writing), Buffer.byteLength(words));
  expect(Buffer.byteLength(reading)).toBe(168);
  expect(Buffer.byteLength(words)).toBe(165);
  // 60 readings of 168 B are 10,080 B; one event of 165 B.
  expect(tally.take()).toBe(
    "sent to 2 views in the last minute: inf:computers:resources 60 frames 10.1 KB, inf:event:firstmate_writing 1 frame 0.2 KB",
  );
  expect(tally.take()).toBeUndefined();
});
