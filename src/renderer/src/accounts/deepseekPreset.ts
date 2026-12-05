import type { CustomFileDefinition } from "@shared/customApiFile";

/**
 * The recipe the DeepSeek chip seeds the connection form with. DeepSeek's
 * subscription speaks Anthropic Messages at this address, with the account
 * token carried in the `x-dsh-auth-token` header (no bearer); a DeepSeek
 * API key in the form's own key field is the per-token alternative. Every
 * line stays editable, and Save runs the form's own checks.
 *
 * Both sizes are stated because the address serves no model list (DeepSeek's
 * catalog answers at the site root, not under this base), so a blank size
 * would stop Save and make the person type four numbers: every model then
 * carries 1,000,000 context and 384,000 output, the values Pi's bundled
 * DeepSeek catalog records for the two models it lists, carried over to the
 * other two as an assumption. These are the sizes a turn asks for (each line
 * sends its output as max_tokens), so a model that allows less answers with
 * an error; a person who knows a tighter cap edits that line.
 */
export const DEEPSEEK_PRESET: CustomFileDefinition = {
  // i18n-exempt: a product's own name
  label: "DeepSeek",
  baseUrl: "https://api.deepseek.com/anthropic",
  protocol: "anthropic-messages",
  headers: [{ name: "x-dsh-auth-token", secret: true }],
  models: [
    { id: "deepseek-flash", context: 1_000_000, output: 384_000 },
    { id: "deepseek-v4-pro", context: 1_000_000, output: 384_000 },
    { id: "deepseek-v4-flash", context: 1_000_000, output: 384_000 },
    // The vision experiment reads text and pictures; the model check
    // discovers that itself, as on any typed line.
    { id: "deepseek-v4-flash-vision-exp", context: 1_000_000, output: 384_000 },
  ],
};
