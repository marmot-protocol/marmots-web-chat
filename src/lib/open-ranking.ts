import {
  OpenRanking,
  type OpenRankingAlgorithm,
  type OpenRankingRequestOptions,
} from "applesauce-extra/open-ranking";

// Ported from the marmot-ts TUI (tui/src/helpers/profile-search.ts). The
// setting itself lives in `rankingService$` / `rankingMethod$`
// (src/lib/settings.ts) instead of a file in the profile directory.

/** The Open Ranking endpoint that searches for people (ORE-05). */
const SEARCH_ENDPOINT = "/search/pubkeys";

/** How many people one search asks the service for. */
const SEARCH_LIMIT = 12;

/** A service that takes longer than this counts as unreachable. */
const SEARCH_TIMEOUT_MS = 10_000;

/** Shown when a typed address can't be a ranking service. */
export const INVALID_RANKING_ADDRESS =
  "Enter an http(s) address without a password, query or fragment.";
const UNREACHABLE = "The search service didn't respond.";

const isPubkey = (text: string) => /^[0-9a-f]{64}$/.test(text);

/** A ranking method: one of the algorithms a service offers for an endpoint. */
export type RankingMethod = OpenRankingAlgorithm;

/** The part of Applesauce's Open Ranking client this app uses. */
export type RankingClient = Pick<
  OpenRanking,
  "provider" | "userSearch" | "discover"
>;

/** Options for {@link ProfileSearch}. */
export type ProfileSearchOptions = {
  /** Creates the client for a service address. Tests substitute a fake. */
  createClient?: (provider: string) => RankingClient;
  /** How long a request may take before the service counts as unreachable. */
  timeoutMs?: number;
};

/**
 * Turns what someone typed into an Open Ranking service address, or null
 * when it can't be one. `ranking.example.com` becomes
 * `https://ranking.example.com` and a trailing slash is dropped. Only http(s)
 * addresses without a password, query or fragment are accepted.
 * @param text - What was typed.
 * @returns The normalized address, or null.
 */
export function parseRankingUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname;
  if (
    !host ||
    (!host.includes(".") && host !== "localhost" && !host.startsWith("["))
  )
    return null;
  // The URL parser drops an empty `user@`, so look for credentials in what was
  // typed rather than in the parsed address.
  const typed = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  if (typed.split(/[/?#]/)[0]?.includes("@") || url.search || url.hash)
    return null;
  return url.toString().replace(/\/$/, "");
}

/**
 * The methods a service's capability document lists for searching people, in
 * the service's order (its default first). The document arrives over the
 * network, so anything malformed is ignored.
 * @param capabilities - The service's `/.well-known/open-ranking.json`.
 * @returns Its people-search methods.
 */
export function searchMethods(capabilities: unknown): RankingMethod[] {
  const document =
    typeof capabilities === "object" && capabilities !== null
      ? (capabilities as Record<string, unknown>)
      : {};
  const listed: unknown = document[SEARCH_ENDPOINT];
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { id, name, description, pov } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !id) return [];
    return [
      {
        id,
        name: typeof name === "string" ? name : "",
        description: typeof description === "string" ? description : "",
        pov: pov === true,
      },
    ];
  });
}

/** `promise`'s result, or a rejection once `ms` passes. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(UNREACHABLE)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(new Error(UNREACHABLE, { cause: error }));
      },
    );
  });
}

/**
 * Finds people through an Open Ranking service.
 *
 * With no service address nothing is searched and nothing leaves the app.
 * Requests are unsigned, so the service learns only the names searched for
 * (and the account's pubkey, for a personalized method).
 */
export class ProfileSearch {
  readonly #createClient: (provider: string) => RankingClient;
  readonly #timeoutMs: number;
  #url = "";
  #method = "";
  #client?: RankingClient;
  /**
   * The methods each service address offers. Only an answer is kept, so a
   * service that couldn't be asked is asked again next time.
   */
  readonly #methods = new Map<string, Promise<RankingMethod[]>>();

  constructor(options: ProfileSearchOptions = {}) {
    this.#createClient =
      options.createClient ?? ((provider) => new OpenRanking(provider));
    this.#timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  }

  /** The service's address, or "" while ranked search is off. */
  get providerUrl(): string {
    return this.#url;
  }

  /** The id of the ranking method chosen for the service; "" is its default. */
  get method(): string {
    return this.#method;
  }

  /**
   * Uses a saved setting. An address that isn't valid, or is empty, turns
   * ranked search off. A new address gets a new client, leaving everything
   * the old service cached behind.
   * @param url - The service's address.
   * @param method - The chosen method's id; "" for the service's default.
   */
  use(url: string, method: string): void {
    const address = url.trim() ? (parseRankingUrl(url) ?? "") : "";
    if (address !== this.#url) {
      this.#client = address ? this.#createClient(address) : undefined;
    }
    this.#url = address;
    this.#method = address ? method : "";
  }

  /**
   * The ranking methods `url` (the configured service by default) offers for
   * searching people, its default first. Rejects when the service can't be
   * asked; the next call tries again.
   * @param url - A service address.
   * @returns The service's people-search methods.
   */
  methods(url = this.#url): Promise<RankingMethod[]> {
    if (!url) return Promise.resolve([]);
    let found = this.#methods.get(url);
    if (!found) {
      // A fresh client each time: Applesauce's remembers a failed request for
      // as long as it lives.
      found = within(this.#createClient(url).discover(), this.#timeoutMs).then(
        searchMethods,
      );
      this.#methods.set(url, found);
      found.catch(() => this.#methods.delete(url));
    }
    return found;
  }

  /**
   * The people the service ranks highest for `term`, best first, as hex
   * pubkeys. Resolves to an empty list while ranked search is off. Rejects
   * when the service can't be reached.
   * @param term - The name searched for; sent to the service.
   * @param pubkey - The account's pubkey; sent only for a personalized method.
   * @returns Hex pubkeys, best first.
   */
  async search(term: string, pubkey?: string): Promise<string[]> {
    const client = this.#client;
    const query = term.trim();
    if (!client || !query) return [];
    const method = await this.#chosenMethod(pubkey);
    const options: OpenRankingRequestOptions = method
      ? { algorithm: method.id }
      : {};
    if (method?.pov && pubkey) options.pov = pubkey;
    const results = await within(
      client.userSearch(query, SEARCH_LIMIT, options),
      this.#timeoutMs,
    );
    const pubkeys = new Set<string>();
    for (const result of results) {
      const key: unknown = result?.pubkey;
      if (typeof key !== "string") continue;
      const lower = key.toLowerCase();
      if (isPubkey(lower)) pubkeys.add(lower);
    }
    return [...pubkeys];
  }

  /**
   * The saved method as the service describes it, or undefined to let the
   * service rank by its default: when no method is saved, the service doesn't
   * offer it, it can't be asked, or a personalized method has no pubkey. A
   * service answers `422` to a method it doesn't offer.
   */
  async #chosenMethod(pubkey?: string): Promise<RankingMethod | undefined> {
    const id = this.#method;
    if (!id) return undefined;
    const offered = await this.methods().then(
      (list) => list.find((method) => method.id === id),
      () => undefined,
    );
    return offered?.pov && !pubkey ? undefined : offered;
  }
}
