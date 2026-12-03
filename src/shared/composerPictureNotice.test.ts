import { expect, it } from "vitest";
import { TURN_IMAGE_MAX_BYTES } from "./cards";
import { COMPOSER_NOTICE_WORDS } from "./composer";
import { inLanguage } from "./i18n/current";

it("says the picture was not attached and names the per-picture limit (issue #404)", () => {
  const max = TURN_IMAGE_MAX_BYTES / (1024 * 1024);
  const notice = () => COMPOSER_NOTICE_WORDS["picture-too-big"];
  expect(inLanguage("en", notice)).toBe(
    `Picture not attached. The limit is ${max} MB per picture.`,
  );
  expect(inLanguage("fr", notice)).toBe(`Image non jointe. La limite est de ${max} Mo par image.`);
});
