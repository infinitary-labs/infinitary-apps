/**
 * What follows "Basic " for an OAuth client with a secret. Only an ID holding a
 * colon, as a web address does, has both values percent-encoded (RFC 6749
 * §2.3.1): as it is, that colon would read as the join. With any other ID both
 * go as they are, because some servers decode nothing and would refuse an
 * encoded secret; so a server that decodes can still misread a secret holding
 * "%" or "+".
 */
export function oauthBasic(clientId: string, secret: string): string {
  const colon = clientId.includes(":");
  const part = (value: string) => (colon ? encodeURIComponent(value) : value);
  return Buffer.from(`${part(clientId)}:${part(secret)}`, "utf8").toString("base64");
}
