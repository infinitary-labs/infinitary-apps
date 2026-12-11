import { Type } from "typebox";
import { MAX_REFERENCES } from "../image/pictureFiles";
import { callWithSignal, crewmateTool, stringEnum } from "../session/tools";
import { IMAGE_BACKGROUNDS, IMAGE_SIZES } from "./codexImage";

/**
 * A crewmate's picture tool (INF-11689's approved plan;
 * docs/image-generation.md): one picture from OpenAI's image model through
 * a Codex plan, written as a new PNG in the working copy or task folder.
 * Served only while a Codex account here may make pictures and its switch
 * is on when the session opens; each call reads the switch and the
 * allowance again.
 */
export const GENERATE_IMAGE_TOOL_NAME = "generate_image";

// i18n-exempt: a tool definition served to the crewmate's model
export const GENERATE_IMAGE_TOOL = crewmateTool({
  name: GENERATE_IMAGE_TOOL_NAME,
  label: "Make a picture",
  description: `Make one picture with OpenAI's image model through the person's Codex plan, counted on its allowance, and save it as a new PNG. Only the prompt and the references you name leave your conversation, to OpenAI. Look at the picture the answer shows before you use it; for a change, call again with it as a reference and a new path.`,
  parameters: Type.Object({
    prompt: Type.String({
      description: "What the picture shows, in full: subject, style, colors, framing and any text.",
    }),
    path: Type.String({
      description:
        "A new .png path in your working copy or task folder; an existing file is never replaced.",
    }),
    references: Type.Optional(
      Type.Array(Type.String(), {
        description: `Up to ${MAX_REFERENCES} PNG, JPEG or WebP pictures in your working copy or task folder for it to follow, such as an earlier frame.`,
      }),
    ),
    size: Type.Optional(
      stringEnum(IMAGE_SIZES, {
        description:
          "Width x height in pixels to ask for; the model may make another. auto lets it pick.",
      }),
    ),
    background: Type.Optional(
      stringEnum(IMAGE_BACKGROUNDS, {
        description: "transparent for a sprite or icon; auto lets the model pick.",
      }),
    ),
  }),
  bind: ({ onGenerateImage }) =>
    onGenerateImage &&
    (async (params, signal) => {
      const { isError: _error, ...output } = await callWithSignal(
        onGenerateImage,
        [params],
        signal,
      );
      return output;
    }),
});
