import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { takeGesture, voidGesture } from "../../src/renderer/src/plugins/frames/frameActivation";

// The captain asked that one genuine panel gesture authorize at most one native action.
test("takes a real click only once", async () => {
  const button = document.createElement("button");
  button.textContent = "Open attachment";
  document.body.append(button);
  voidGesture();
  const results: boolean[] = [];
  button.addEventListener("click", () => {
    results.push(takeGesture(), takeGesture());
  });
  await userEvent.click(button);
  expect(results).toEqual([true, false]);
});

// A voided press cannot authorize a later action.
test("voiding a press prevents it from authorizing a later action", async () => {
  const button = document.createElement("button");
  button.textContent = "Move focus";
  document.body.append(button);
  voidGesture();
  const results: boolean[] = [];
  button.addEventListener("click", () => {
    voidGesture();
    results.push(takeGesture());
  });
  await userEvent.click(button);
  expect(results).toEqual([false]);
});

afterEach(() => {
  document.body.replaceChildren();
  voidGesture();
});
