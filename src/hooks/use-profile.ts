import { use$ } from "applesauce-react/hooks";

import { eventStore } from "@/lib/nostr";
import { npubShort } from "@/lib/profile-search";

export { npubShort };

/** Reactive kind-0 profile for a pubkey (auto-fetched via the store loader). */
export function useProfile(pubkey: string | undefined) {
  return use$(
    () => (pubkey ? eventStore.profile(pubkey) : undefined),
    [pubkey],
  );
}

/** Best display name for a pubkey, falling back to a short npub. */
export function useDisplayName(pubkey: string | undefined): string {
  const profile = useProfile(pubkey);
  if (!pubkey) return "unknown";
  return profile?.display_name || profile?.name || npubShort(pubkey);
}
