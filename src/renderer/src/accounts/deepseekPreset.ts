import type { CustomFileDefinition } from "@shared/customApiFile";

/**
 * The recipe the DeepSeek chip seeds the connection form with. DeepSeek's
 * subscription speaks Anthropic Messages at this address, with the account
 * token carried in the `x-dsh-auth-token` header (no bearer); a DeepSeek
 * API key in the form's own key field is the per-token alternative. Every
 * line stays editable, and Save runs the form's own checks. Sizes the list
 * does not state stay blank for the server to fill.
 */
export const DEEPSEEK_PRESET: CustomFileDefinition = {
  // i18n-exempt: a product's own name
  label: "DeepSeek",
  baseUrl: "https://api.deepseek.com/anthropic",
  protocol: "anthropic-messages",
  headers: [{ name: "x-dsh-auth-token", secret: true }],
  models: [
    { id: "deepseek-flash", context: 1_000_000, output: 0 },
    { id: "deepseek-v4-pro", context: 1_000_000, output: 0 },
    { id: "deepseek-v4-flash", context: 1_000_000, output: 0 },
    // The vision experiment reads text and pictures; the model check
    // discovers that itself, as on any typed line.
    { id: "deepseek-v4-flash-vision-exp", context: 1_000_000, output: 0 },
  ],
};
