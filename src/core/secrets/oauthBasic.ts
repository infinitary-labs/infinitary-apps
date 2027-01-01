/**
 * What follows "Basic " for an OAuth client with a secret. Only what a server
 * that decodes as RFC 6749 §2.3.1 says would misread is percent-encoded: "%"
 * in either value, and a colon in the ID, which would read as the join, as one
 * in a web address does. Everything else goes as it is, because some servers
 * decode nothing and would refuse an encoded secret; so a server that reads
 * "+" as a space still refuses a secret holding one.
 */
export function oauthBasic(clientId: string, secret: string): string {
  const percent = (value: string) => value.replaceAll("%", "%25");
  return Buffer.from(
    `${percent(clientId).replaceAll(":", "%3A")}:${percent(secret)}`,
    "utf8",
  ).toString("base64");
}
