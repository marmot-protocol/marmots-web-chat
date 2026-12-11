import { useEffect, useMemo, useState } from "react";
import { use$ } from "applesauce-react/hooks";
import { combineLatest, map, of, startWith } from "rxjs";

import { useDebounce } from "@/hooks/use-debounce";
import { eventStore } from "@/lib/nostr";
import {
  directProfileTarget,
  memberMatches,
  mergeCandidates,
  type ProfileCandidate,
} from "@/lib/profile-search";
import { profileSearch } from "@/lib/ranking";
import { rankingService$ } from "@/lib/settings";
import type { ProfileContent } from "applesauce-core/helpers";

const NO_PROFILES: ReadonlyMap<string, ProfileContent> = new Map();
const NO_RANKED: string[] = [];

/** How long typing must pause before a name is sent to the ranking service. */
const RANKED_SEARCH_DELAY_MS = 400;

/**
 * Kind 0 profiles for several pubkeys, keyed by pubkey. Each loads through the
 * shared `eventStore` and its loader; a pubkey whose profile hasn't arrived
 * (or who has none) is absent.
 * @param pubkeys - Hex pubkeys.
 * @returns Parsed profile content by pubkey.
 * @example
 * const profiles = useProfiles(members);
 * const alice = profiles.get(alicePubkey)?.name;
 */
export function useProfiles(
  pubkeys: readonly string[],
): ReadonlyMap<string, ProfileContent> {
  const key = pubkeys.join(",");
  const profiles = use$(() => {
    const keys = key ? key.split(",") : [];
    if (!keys.length) return of(NO_PROFILES);
    return combineLatest(
      keys.map((pubkey) =>
        // A missing profile never emits, so start each one as unknown.
        eventStore.profile(pubkey).pipe(
          startWith(undefined),
          map((profile) => [pubkey, profile] as const),
        ),
      ),
    ).pipe(
      map(
        (entries) =>
          new Map(
            entries.filter(
              (entry): entry is readonly [string, ProfileContent] =>
                entry[1] !== undefined,
            ),
          ),
      ),
    );
  }, [key]);
  return profiles ?? NO_PROFILES;
}

/** Where the ranked part of a mention search stands. */
export type RankedSearchStatus = "off" | "idle" | "loading" | "done" | "failed";

type RankedSearch =
  | { state: "loading"; term: string }
  | { state: "done"; term: string; ranked: string[] }
  | { state: "failed"; term: string };

/**
 * People to suggest for an `@mention`: a typed key, the chat's members who
 * match `query` (searched on this device), then people the configured Open
 * Ranking service ranks for it. Only `query` (and, for a personalized ranking
 * method, `pubkey`) is sent to the service, after typing pauses; with no
 * service configured nothing leaves the app.
 * @param options.members - Everyone in the chat.
 * @param options.query - The name typed after `@`, or undefined while not mentioning.
 * @param options.pubkey - The account's pubkey.
 * @returns The candidates, their profiles and the ranked search's status.
 * @example
 * const { candidates, profiles, status } = useMentionSearch({
 *   members,
 *   query: mention?.query,
 *   pubkey: account?.pubkey,
 * });
 */
export function useMentionSearch(options: {
  members: readonly string[];
  query: string | undefined;
  pubkey?: string;
}): {
  candidates: ProfileCandidate[];
  profiles: ReadonlyMap<string, ProfileContent>;
  status: RankedSearchStatus;
} {
  const { members, pubkey } = options;
  const service = use$(rankingService$) ?? "";
  const term = options.query?.trim() ?? "";
  const direct = term ? directProfileTarget(term) : null;
  // A typed key is used as is, never sent anywhere.
  const searchable = !!service && !!term && direct === null;
  const debounced = useDebounce(searchable ? term : "", RANKED_SEARCH_DELAY_MS);
  const [search, setSearch] = useState<RankedSearch>();

  useEffect(() => {
    if (!debounced) return;
    // Drop a result that arrives after the term or the service changed.
    let current = true;
    setSearch({ state: "loading", term: debounced });
    profileSearch.search(debounced, pubkey).then(
      (ranked) => {
        if (current) setSearch({ state: "done", term: debounced, ranked });
      },
      () => {
        if (current) setSearch({ state: "failed", term: debounced });
      },
    );
    return () => {
      current = false;
    };
  }, [debounced, pubkey, service]);

  // Results only describe the text they were found for.
  const fresh = searchable && search?.term === term ? search : undefined;
  const ranked = fresh?.state === "done" ? fresh.ranked : NO_RANKED;
  const wanted = useMemo(
    () => [...new Set([...members, ...ranked, ...(direct ? [direct] : [])])],
    [members, ranked, direct],
  );
  const profiles = useProfiles(wanted);
  const candidates = useMemo(
    () =>
      options.query === undefined
        ? []
        : mergeCandidates({
            direct,
            matches: memberMatches(members, profiles, term),
            ranked,
            members,
          }),
    [options.query, direct, members, profiles, term, ranked],
  );

  const status: RankedSearchStatus = !service
    ? "off"
    : !searchable
      ? "idle"
      : (fresh?.state ?? "loading");
  return { candidates, profiles, status };
}
