/**
 * The link addresses a person can use outside the app, which Copy address and
 * the copy key on a focused link take. A relative link, one into a card's own
 * page included, resolves against the address that holds the page, so a reader
 * that has the link's written href judges that, not the resolved one.
 */
export const COPYABLE_ADDRESS = /^(https?|mailto):/i;
