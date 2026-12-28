import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { QuotaMicroMeter } from "./QuotaMicroMeter";

/** What a reader sees without resting on the meter: its text, never an attribute. */
const drawn = (meter: React.ReactElement) => renderToStaticMarkup(meter).replace(/<[^>]*>/g, " ");

it("draws when the allowance resets beside what is left, with no hover", () => {
  const meter = (
    <QuotaMicroMeter label="weekly" percentRemaining={41} resetText="resets Jan 3, 05:00" />
  );
  expect(drawn(meter).replace(/\s+/g, " ").trim()).toBe("weekly 41% · resets Jan 3, 05:00");
  expect(renderToStaticMarkup(meter)).toContain(
    'aria-label="weekly 41% left · resets Jan 3, 05:00"',
  );
});

it("draws nothing after the percent when the reset is unknown", () => {
  expect(drawn(<QuotaMicroMeter label="weekly" percentRemaining={41} />).trim()).toMatch(/41%$/);
});
