# Grok pictures

The captain asked whether crewmates could make pictures with a Grok subscription the way they do with a Codex plan, and approved INF-12002's plan, whose one part this is, with the Grok row starting on, as INF-11689's `image_default` answer set for Codex.
A crewmate's `generate_image` now also makes a picture through the person's Grok subscription, with one request to xAI's images endpoint, after the crewmate's own sign-in and the Codex accounts (`docs/image-generation.md`).
It takes a `.jpg` path as well as a `.png` one and asks each service for that format; Grok makes only JPEG pictures with no transparent background, so a `.png` path or a transparent background goes to Codex alone.
The tool is served while the crewmate's computer has a Codex account or a Grok subscription that may make pictures; the Grok meter is read at each call, and no Grok picture is made without a reading that shows credits left.
The first mate's own tools and prompt are unchanged.

## Served sentence ledger

From `node scripts/served-sentences.ts`, crewmate side:

1. tool generate_image: "Make one picture with OpenAI's image model through the person's Codex plan, counted on its allowance, and save it as a new PNG." Kept: it says the same of Codex and adds Grok and JPEG.
2. tool generate_image: "Only the prompt and the reference pictures you name leave your conversation, to OpenAI." Kept: "to the service that makes it" names OpenAI or xAI, which the answer names.
3. tool generate_image: "The answer gives the path, size and transparency, and shows the picture: ..." Kept: it adds that the answer names the service.
4. tool generate_image · path: "Where to save it: a new .png path ..." Kept: it adds `.jpg` and that the picture is made in that format.
5. tool generate_image · size: "Width x height in pixels to ask for; ..." Kept: it adds how Grok reads it.
6. tool generate_image · background: "transparent for a sprite or icon on no background; auto lets the model pick." Kept: the transparent sentence stays and adds that it needs a `.png` path and only Codex makes it.
7. crewmate instructions, crewmates served the tool: "You can make pictures with your `generate_image` tool, through the person's Codex plan and counted on its allowance: ..." Kept: it now reads "through the person's Codex plan or Grok subscription".

- Added (tool description): Your own sign-in is tried first when it makes pictures, then Codex, then Grok; Grok makes only JPEG pictures with no transparent background, so a .png path or a transparent background goes to Codex alone.
- Altered (tool answers): `generate_image made "<path>"` now continues `with Codex:` or `with Grok:` and names a JPEG's size; `generate_image made nothing: <reason>.` gains fixed reasons for each Grok switch, account, meter and xAI failure, and for a transparent background with a `.jpg` path.

This adds about 60 tokens to a served crewmate's tool list and about 3 to its instructions, and changes no first mate fixed context.
