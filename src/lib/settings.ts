import { relaySet } from "applesauce-core/helpers";
import { BehaviorSubject } from "rxjs";

/** Persist a BehaviorSubject to localStorage under `key`. */
export function persist<T>(key: string, subject: BehaviorSubject<T>) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) subject.next(JSON.parse(raw));
  } catch {}
  subject.subscribe((value) => {
    localStorage.setItem(key, JSON.stringify(value));
  });
}

/** Public NIP-65 indexers used to discover other users' relay lists/profiles. */
const DEFAULT_LOOKUP_RELAYS = [
  "wss://relay.us.whitenoise.chat",
  "wss://relay.eu.whitenoise.chat",
  "wss://purplepag.es",
  "wss://index.hzrd149.com",
];

/** General-purpose relays used to bootstrap discovery. */
const DEFAULT_EXTRA_RELAYS = relaySet([
  "wss://relay.damus.io",
  "wss://nos.lol",
]);

/** The default relay a freshly-created account adopts as its outbox + inbox. */
export const DEFAULT_NEW_ACCOUNT_RELAY = "wss://relay.us.whitenoise.chat";

export const extraRelays$ = new BehaviorSubject<string[]>(DEFAULT_EXTRA_RELAYS);
persist("extra-relays", extraRelays$);

export const lookupRelays$ = new BehaviorSubject<string[]>(
  DEFAULT_LOOKUP_RELAYS,
);
persist("lookup-relays", lookupRelays$);

/** Automatically publish a key package on startup if none exists. */
export const autoCreateKeyPackage$ = new BehaviorSubject<boolean>(true);
persist("auto-create-key-package", autoCreateKeyPackage$);

/**
 * Developer debug mode. When enabled, the marmot engine is configured to retain
 * and process *everything* — the full per-group fork-history tree is persisted
 * (so it survives reloads) and undecryptable events are kept indefinitely for
 * retry — and each group exposes a debug view (fork graph + pending events).
 * Off by default; it takes effect the next time an
 * account starts (sign in / reload), because the retention config is wired
 * into the marmot client at construction.
 */
export const debugMode$ = new BehaviorSubject<boolean>(false);
persist("debug-mode", debugMode$);

/**
 * Open Ranking service used to find people to @mention who aren't in the chat.
 * Empty (the default) turns ranked search off: mentions then search only the
 * chat's members on this device and nothing is sent anywhere. Names typed
 * after `@` are sent to this service, unsigned.
 */
export const rankingService$ = new BehaviorSubject<string>("");
persist("ranking-service", rankingService$);

/**
 * Id of the ranking method chosen on `rankingService$`; "" uses the service's
 * default. A personalized method also sends the account's public key.
 */
export const rankingMethod$ = new BehaviorSubject<string>("");
persist("ranking-method", rankingMethod$);

/** Which list the sidebar shows: direct messages or groups. */
export type SidebarTab = "dm" | "groups";

/** The sidebar's active tab. Direct messages by default. */
export const sidebarTab$ = new BehaviorSubject<SidebarTab>("dm");
persist("sidebar-tab", sidebarTab$);
