import type { CustomApiView } from "@shared/customApi";
import type {
  CustomLink,
  CustomLinkCandidate,
  CustomLinkSaveResult,
  CustomLinkView,
} from "@shared/customLink";
import { englishOf, type Said, said, wordSaid } from "@shared/i18n/said";
import type { ComputerSignIns } from "@shared/signIns";
import { normalizeCustomApiBase } from "../pi/customApiPolicy";

const worded = (fact: Said) => wordSaid(fact) ?? englishOf(fact);

/** One of a computer's custom connections with its provider id. */
export type CustomConnection = {
  providerId: string;
  accountId?: string;
  view: CustomApiView;
};

/**
 * What `CustomLinks` reads from the work computers: what each last said of
 * its sign-ins, its name, whether it is still paired, and which computers
 * exist to read followed connections from.
 */
export type CustomLinkDevices = {
  ids: () => string[];
  said: (deviceId: string) => Omit<ComputerSignIns, "served"> | null;
  nameOf: (deviceId: string) => string;
  /** Whether the computer is still paired; true while the list of them cannot be read. */
  known: (deviceId: string) => boolean;
};

export type CustomLinksOptions = {
  getLinks: () => CustomLink[];
  setLinks: (links: CustomLink[]) => void;
  /** This computer's own custom connections, each with its provider id. */
  home: () => CustomConnection[];
  devices: CustomLinkDevices;
};

/**
 * Links between this computer's custom API connections and a work
 * computer's own (docs/custom-api.md, "Linked connections"): each computer
 * keeps its own random provider id, and the link pairs this computer's
 * models with the other computer's. This computer owns every link and keeps
 * it in its settings; nothing is stored or sent to the work computer.
 *
 * One connection links at most one connection on each work computer, so the
 * same home connection may link with a connection on each of several work
 * computers. A work connection made with Use that still follows a home
 * connection by its account id and matches its address and protocol counts
 * as linked with the same model ids, without a stored pair.
 *
 * A link counts only while its computer is paired and both connections
 * exist and match; a stored link that does not match now is left out of
 * `links()` but kept, because a connection list that could not be read looks
 * empty. A stored link is deleted when its computer is no longer paired, when
 * it is removed, or when a save replaces a stored link of either connection
 * on that computer. An edit that saves a new connection leaves the old
 * connection and its link in place while both old connections still exist
 * and match.
 */
export class CustomLinks {
  constructor(private readonly options: CustomLinksOptions) {}

  /** The links as they stand; followed connections count too. */
  links(): CustomLink[] {
    const stored = this.liveStored(this.pairedStored());
    const explicit = new Set(stored.map(remoteKey));
    return [
      ...stored,
      ...this.implicitLinks(stored).filter((link) => !explicit.has(remoteKey(link))),
    ];
  }

  /** Stored links whose computer is still paired; unpaired computers lose theirs. */
  private pairedStored(): CustomLink[] {
    const stored = this.options.getLinks();
    const paired = stored.filter((link) => this.options.devices.known(link.deviceId));
    if (paired.length !== stored.length) this.options.setLinks(paired);
    return paired;
  }

  private liveStored(stored: readonly CustomLink[]): CustomLink[] {
    return stored.filter((link) => this.live(link));
  }

  private live(link: CustomLink): boolean {
    const home = this.options.home().find((entry) => entry.providerId === link.homeProviderId);
    if (!home) return false;
    // A computer that has not listed its connections since this start says nothing about them.
    if (!this.options.devices.said(link.deviceId)?.custom) return true;
    const remote = this.remote(link.deviceId, link.remoteProviderId);
    return Boolean(remote && this.matches(home.view, remote.view));
  }

  private remotes(deviceId: string): CustomConnection[] {
    const said = this.options.devices.said(deviceId);
    if (!said) return [];
    return (said.custom ?? []).flatMap((view) => {
      const account = said.accounts.find((row) => row.id === view.accountId);
      return account
        ? [
            {
              providerId: account.providerId,
              ...(view.accountId ? { accountId: view.accountId } : {}),
              view,
            },
          ]
        : [];
    });
  }

  private remote(deviceId: string, remoteProviderId: string): CustomConnection | undefined {
    return this.remotes(deviceId).find((entry) => entry.providerId === remoteProviderId);
  }

  private canonical(view: CustomApiView): { baseUrl: string; protocol: string } {
    let baseUrl = view.baseUrl;
    try {
      baseUrl = normalizeCustomApiBase(view.baseUrl, view.mode).baseUrl;
    } catch {
      /* A saved address is canonical already; keep it as it is. */
    }
    return { baseUrl, protocol: view.protocol };
  }

  private matches(home: CustomApiView, remote: CustomApiView): boolean {
    const a = this.canonical(home);
    const b = this.canonical(remote);
    return a.baseUrl === b.baseUrl && a.protocol === b.protocol;
  }

  /**
   * Work connections that follow one of this computer's connections by its
   * account id, still match its address and protocol, and have no stored or
   * implicit link already covering that home connection on their computer.
   * They count as linked with matching same-id models.
   */
  private implicitLinks(stored: readonly CustomLink[]): CustomLink[] {
    const homes = this.options.home();
    const out: CustomLink[] = [];
    for (const deviceId of this.options.devices.ids()) {
      if (!this.options.devices.known(deviceId)) continue;
      const said = this.options.devices.said(deviceId);
      if (!said?.custom) continue;
      const taken = [...stored, ...out].filter((link) => link.deviceId === deviceId);
      const linkedHomes = new Set(taken.map((link) => link.homeProviderId));
      const linkedRemotes = new Set(taken.map((link) => link.remoteProviderId));
      for (const remote of this.remotes(deviceId)) {
        const followed = remote.view.home?.name;
        if (!followed) continue;
        const home = homes.find((entry) => entry.accountId === followed);
        if (!home || !this.matches(home.view, remote.view)) continue;
        if (linkedRemotes.has(remote.providerId) || linkedHomes.has(home.providerId)) continue;
        const remoteModels = new Set(remote.view.models.map((model) => model.id));
        out.push({
          deviceId,
          remoteProviderId: remote.providerId,
          homeProviderId: home.providerId,
          models: home.view.models
            .filter((model) => remoteModels.has(model.id))
            .map((model) => ({ homeModelId: model.id, remoteModelId: model.id })),
        });
        linkedRemotes.add(remote.providerId);
        linkedHomes.add(home.providerId);
      }
    }
    return out;
  }

  /** One work computer's connection as Settings draws it: its link, or the home connections it may link to. */
  view(deviceId: string, remoteProviderId: string): CustomLinkView {
    const links = this.links();
    const link = links.find(
      (entry) => entry.deviceId === deviceId && entry.remoteProviderId === remoteProviderId,
    );
    if (!link) {
      const candidates = this.candidates(deviceId, remoteProviderId, links);
      const alreadyLinked =
        candidates.length === 0 && this.hasLinkedMatch(deviceId, remoteProviderId, links);
      return {
        deviceId,
        remoteProviderId,
        link: null,
        candidates,
        ...(alreadyLinked ? { alreadyLinked: true } : {}),
      };
    }
    const home = this.options.home().find((entry) => entry.providerId === link.homeProviderId);
    const remote = this.remote(deviceId, remoteProviderId);
    return {
      deviceId,
      remoteProviderId,
      link,
      candidates: [],
      homeLabel: home?.view.label ?? link.homeProviderId,
      ...(remote ? { remoteLabel: remote.view.label } : {}),
    };
  }

  private hasLinkedMatch(
    deviceId: string,
    remoteProviderId: string,
    links: readonly CustomLink[],
  ): boolean {
    const remote = this.remote(deviceId, remoteProviderId);
    if (!remote) return false;
    const linkedHome = new Set(
      links.filter((link) => link.deviceId === deviceId).map((link) => link.homeProviderId),
    );
    return this.options
      .home()
      .some((entry) => linkedHome.has(entry.providerId) && this.matches(entry.view, remote.view));
  }

  private candidates(
    deviceId: string,
    remoteProviderId: string,
    links: readonly CustomLink[],
  ): CustomLinkCandidate[] {
    const remote = this.remote(deviceId, remoteProviderId);
    if (!remote) return [];
    const linkedHome = new Set(
      links.filter((link) => link.deviceId === deviceId).map((link) => link.homeProviderId),
    );
    return this.options
      .home()
      .filter((entry) => !linkedHome.has(entry.providerId) && this.matches(entry.view, remote.view))
      .map((entry) => ({
        homeProviderId: entry.providerId,
        label: entry.view.label,
        baseUrl: this.canonical(entry.view).baseUrl,
        protocol: entry.view.protocol,
        models: entry.view.models.map((model) => ({ id: model.id, checked: model.checked })),
      }));
  }

  /**
   * Saves or updates this computer's link, or refuses in words a person
   * reads: a connection gone, an address or protocol that does not match, a
   * connection already linked on that computer, or a model paired twice or
   * not listed. Nothing is sent to the work computer.
   */
  async save(input: CustomLink): Promise<CustomLinkSaveResult> {
    const { devices } = this.options;
    const name = devices.nameOf(input.deviceId);
    const home = this.options.home().find((entry) => entry.providerId === input.homeProviderId);
    if (!home) return { ok: false, text: worded(said("accountsCustomLinkGoneHere")) };
    const remote = this.remote(input.deviceId, input.remoteProviderId);
    if (!remote)
      return {
        ok: false,
        text: worded(said("accountsCustomLinkGoneThere", { computer: name })),
      };
    if (!this.matches(home.view, remote.view))
      return {
        ok: false,
        text: worded(said("accountsCustomLinkMismatch", { home: home.view.label })),
      };
    const stored = this.pairedStored();
    const liveStored = this.liveStored(stored);
    const live = [...liveStored, ...this.implicitLinks(liveStored)];
    const updating = (link: CustomLink) =>
      link.deviceId === input.deviceId &&
      link.remoteProviderId === input.remoteProviderId &&
      link.homeProviderId === input.homeProviderId &&
      stored.includes(link);
    const clash = live.find(
      (link) =>
        !updating(link) &&
        link.deviceId === input.deviceId &&
        (link.homeProviderId === input.homeProviderId ||
          link.remoteProviderId === input.remoteProviderId),
    );
    if (clash)
      return {
        ok: false,
        text: worded(said("accountsCustomLinkAlreadyLinked")),
      };
    const homeModels = new Set(home.view.models.map((model) => model.id));
    const remoteModels = new Set(remote.view.models.map((model) => model.id));
    const pairedHome = new Set<string>();
    const pairedRemote = new Set<string>();
    for (const pair of input.models) {
      if (!homeModels.has(pair.homeModelId))
        return {
          ok: false,
          text: worded(
            said("accountsCustomLinkHomeModelGone", {
              home: home.view.label,
              model: pair.homeModelId,
            }),
          ),
        };
      if (!remoteModels.has(pair.remoteModelId))
        return {
          ok: false,
          text: worded(
            said("accountsCustomLinkRemoteModelGone", {
              computer: name,
              connection: remote.view.label,
              model: pair.remoteModelId,
            }),
          ),
        };
      if (pairedHome.has(pair.homeModelId) || pairedRemote.has(pair.remoteModelId))
        return { ok: false, text: worded(said("accountsCustomLinkModelOnce")) };
      pairedHome.add(pair.homeModelId);
      pairedRemote.add(pair.remoteModelId);
    }
    const link: CustomLink = {
      deviceId: input.deviceId,
      remoteProviderId: input.remoteProviderId,
      homeProviderId: input.homeProviderId,
      models: input.models.map((pair) => ({ ...pair })),
    };
    this.options.setLinks([
      ...stored.filter(
        (entry) =>
          !(
            entry.deviceId === link.deviceId &&
            (entry.homeProviderId === link.homeProviderId ||
              entry.remoteProviderId === link.remoteProviderId)
          ),
      ),
      link,
    ]);
    return { ok: true };
  }

  /** Removes this computer's link covering one work connection; a followed connection needs none. */
  async remove(deviceId: string, remoteProviderId: string): Promise<{ ok: true }> {
    const stored = this.options.getLinks();
    this.options.setLinks(
      stored.filter(
        (entry) => !(entry.deviceId === deviceId && entry.remoteProviderId === remoteProviderId),
      ),
    );
    return { ok: true };
  }
}

function remoteKey(link: CustomLink): string {
  return `${link.deviceId}\u0000${link.remoteProviderId}`;
}
