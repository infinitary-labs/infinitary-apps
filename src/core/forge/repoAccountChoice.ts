/**
 * Which account acts for a repository, found from what each account may do
 * there (issue 585: a private repository of a second account is "not found"
 * to the first). An account named like the repository's owner is the owner's
 * own and wins without a read; else the default account if it can push, else
 * the first other that can, else one that can read. `unknown` answers (the
 * host could not be asked) decide nothing, so a later try may choose.
 */
export type Reach = "push" | "read" | "none" | "unknown";

export type ChoosableAccount = { login: string | null; isDefault: boolean };

export async function chooseRepoAccount(input: {
  owner: string;
  /** The host's accounts, default first. */
  accounts: readonly ChoosableAccount[];
  reach: (login: string) => Promise<Reach>;
}): Promise<string | undefined> {
  const named = input.accounts.filter(
    (account): account is { login: string; isDefault: boolean } => account.login !== null,
  );
  const first = input.owner.split("/")[0]?.toLowerCase();
  const own = named.find((account) => account.login.toLowerCase() === first);
  if (own) return own.login;
  const reads = await Promise.all(
    named.map(async (account) => ({ ...account, reach: await input.reach(account.login) })),
  );
  const mine = reads.find((read) => read.isDefault);
  if (mine?.reach === "push") return mine.login;
  // A stronger account that could not be asked may still push: the choice is saved for good, so wait.
  if (reads.some((read) => read.reach === "unknown")) return undefined;
  const pick =
    reads.find((read) => read.reach === "push") ?? reads.find((read) => read.reach === "read");
  return pick?.login;
}
