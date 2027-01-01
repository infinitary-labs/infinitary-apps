/**
 * What follows "Basic " for an OAuth client with a secret. RFC 6749 §2.3.1
 * encodes the ID and the secret each before the colon joins them, so a colon
 * in an ID that is a web address does not read as the join. A space goes as
 * "%20", never "+": a server that only percent-decodes, as Authentik does,
 * would keep the "+".
 */
export function oauthBasic(clientId: string, secret: string): string {
  return Buffer.from(
    `${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`,
    "utf8",
  ).toString("base64");
}
