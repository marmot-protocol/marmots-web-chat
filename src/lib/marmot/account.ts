import type { EventSigner } from "applesauce-core";
import type { EventStore } from "applesauce-core/event-store";
import { npubEncode } from "applesauce-core/helpers/pointers";
import type { ProfileContent } from "applesauce-core/helpers/profile";
import { relaySet } from "applesauce-core/helpers/relays";
import { bytesToHex } from "applesauce-core/helpers/event";
import type { Unsubscribable } from "@internet-privacy/marmot-ts/client";
import {
  BehaviorSubject,
  Observable,
  Subscription,
  distinctUntilChanged,
  map,
  switchMap,
} from "rxjs";

import type { AppGroup, AppMarmotClient, StatusLine } from "@/lib/marmot/types";
import type { Directory } from "@/lib/marmot/discovery";
import type { MarmotNetwork } from "@/lib/marmot/network";
import { KeyPackageDiscovery } from "@/lib/marmot/invitations";
import { GroupTimeline } from "@/lib/marmot/timeline";
import type { MessageSender } from "@/lib/marmot/message-outbox";
import { groupName } from "@/lib/marmot/actions/guards";
import { retryPendingChanges } from "@/lib/marmot/actions/group-admin";
import { retireLegacySlotKeyPackages } from "@/lib/marmot/actions/key-packages";
import {
  sendMedia,
  sendPreparedMessage,
  sendText,
} from "@/lib/marmot/actions/messages";
import {
  publishProfile,
  publishRelayLists,
  type IdentityPublisher,
} from "@/lib/marmot/actions/identity";

/** Dependencies supplied by setup.ts; this module has no application singletons. */
export interface MarmotAccountOptions {
  client: AppMarmotClient;
  network: MarmotNetwork;
  directory: Directory;
  /** Shared reactive event cache (public Nostr data). */
  eventStore: EventStore;
  signer: EventSigner;
  pubkey: string;
  /** Bootstrap/discovery relays — read-only, never a publish target. */
  relays: string[];
  /** True for a freshly-created account (seeds outbox/inbox from `relays`). */
  fresh: boolean;
  /** This device's key-package slot (`d` tag / clientId). */
  clientId: string;
  /** Current lookup relays, read lazily so settings changes take effect. */
  lookupRelays?: () => string[];
  /** Display name to publish as the kind 0 profile on first start (fresh only). */
  initialProfileName?: string;
}

const MAX_NOTICES = 200;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Background runtime for one signed-in account. The UI reads groups, invites,
 * key packages and history from {@link client} directly; this class owns only
 * what no library can: the account's public relay lists and profile, KeyPackage
 * upkeep for this browser's slot, live group connections, per-group chat windows,
 * and warnings from background work.
 */
export class MarmotAccount {
  readonly client: AppMarmotClient;
  readonly network: MarmotNetwork;
  readonly directory: Directory;
  readonly eventStore: EventStore;
  readonly signer: EventSigner;
  readonly pubkey: string;
  readonly npub: string;
  readonly clientId: string;
  /** Bootstrap/discovery relays. */
  readonly relays: string[];
  readonly keyPackageDiscovery: KeyPackageDiscovery;

  /** The account's published NIP-65 outbox relays (empty until discovered). */
  readonly outboxRelays$: BehaviorSubject<string[]>;
  /** The account's published kind 10050 invite inbox relays. */
  readonly inboxRelays$: BehaviorSubject<string[]>;
  /** Warnings and errors that need the user's attention. */
  readonly notices$ = new BehaviorSubject<StatusLine[]>([]);
  /** True once saved groups have been loaded into `client.groups.loaded`. */
  readonly groupsRestored$ = new BehaviorSubject(false);

  /** Sends for the optimistic message outbox, resolving groups by ID. */
  readonly messageSender: MessageSender;

  readonly #fresh: boolean;
  readonly #lookupRelays: () => string[];
  readonly #initialProfileName?: string;
  readonly #abort = new AbortController();
  readonly #timelines = new Map<AppGroup, GroupTimeline>();
  readonly #subscriptions = new Subscription();

  #noticeSeq = 0;
  #relayListsAuthoritative = false;
  #relayListsPromise?: Promise<void>;
  #stopped = false;
  #disposed = false;
  #startPromise?: Promise<void>;
  readonly #keyPackageWork = new Set<Promise<void>>();

  readonly #onUnreadable = () =>
    this.notify("(dropped an unreadable group event)");
  readonly #onLoadFailed = (groupId: Uint8Array, error: unknown) =>
    this.notify(
      `Could not load saved group ${bytesToHex(groupId).slice(0, 8)}…: ${errorText(error)}`,
      "error",
    );
  // Live groups resubscribe on their own after a relay ends a subscription,
  // so this is diagnostic only; a banner line per relay hiccup would be noise.
  readonly #onSubscriptionEnded = (groupId: Uint8Array, error?: unknown) =>
    console.warn(
      "[marmot] relay ended a group subscription; reconnecting",
      bytesToHex(groupId),
      error,
    );
  readonly #onDisbanded = (groupId: Uint8Array) =>
    this.notify(`"${this.#groupLabel(groupId)}" was disbanded`);
  readonly #onRemoved = (groupId: Uint8Array) =>
    this.notify(`You were removed from "${this.#groupLabel(groupId)}"`);
  readonly #onGroupsUpdated = (groups: AppGroup[]) => {
    for (const [group, timeline] of this.#timelines) {
      if (groups.includes(group)) continue;
      timeline.dispose();
      this.#timelines.delete(group);
    }
  };

  constructor(options: MarmotAccountOptions) {
    this.client = options.client;
    this.network = options.network;
    this.directory = options.directory;
    this.eventStore = options.eventStore;
    this.signer = options.signer;
    this.pubkey = options.pubkey;
    this.npub = npubEncode(options.pubkey);
    this.clientId = options.clientId;
    this.relays = options.relays;
    this.#fresh = options.fresh;
    this.#lookupRelays = options.lookupRelays ?? (() => []);
    this.#initialProfileName = options.initialProfileName;
    this.outboxRelays$ = new BehaviorSubject(this.#fresh ? this.relays : []);
    this.inboxRelays$ = new BehaviorSubject(this.#fresh ? this.relays : []);
    this.keyPackageDiscovery = new KeyPackageDiscovery({
      directory: this.directory,
      network: this.network,
      relays: this.relays,
      lookupRelays: this.#lookupRelays,
      signal: this.#abort.signal,
      log: (text, level) => {
        if (level && level !== "info") this.notify(text, level);
      },
    });
    const group = (groupId: string) => this.group(groupId);
    this.messageSender = {
      sendText: (groupId, ...args) =>
        sendText(this.client, group(groupId), ...args),
      sendMedia: (groupId, ...args) =>
        sendMedia(this.client, group(groupId), ...args),
      sendPreparedMessage: (groupId, rumor) =>
        sendPreparedMessage(this.client, group(groupId), rumor),
    };
  }

  /** Aborted when the account stops; pass to long-running work. */
  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  /**
   * A loaded group by ID, without waiting for storage.
   * @param groupId - Hex group ID.
   * @returns The group, if loaded.
   */
  findGroup(groupId: string): AppGroup | undefined {
    return this.client.groups.loaded.find((group) => group.idStr === groupId);
  }

  /**
   * A loaded group by ID.
   * @param groupId - Hex group ID.
   * @returns The group; throws when it is not loaded.
   */
  group(groupId: string): AppGroup {
    const group = this.findGroup(groupId);
    if (!group) throw new Error("group is not loaded");
    return group;
  }

  // --- lifecycle -------------------------------------------------------------

  /** Start this account once; callers share initialization and its failure. */
  start(): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error("Account is stopped"));
    return (this.#startPromise ??= this.#start());
  }

  async #start(): Promise<void> {
    if (this.#fresh) {
      await this.saveRelayLists(
        this.outboxRelays$.value,
        this.inboxRelays$.value,
      );
      if (this.#stopped) return;
      if (this.#initialProfileName)
        await this.saveProfile({ name: this.#initialProfileName });
    }
    if (this.#stopped) return;
    const groups = this.client.groups;
    groups.on("unreadable", this.#onUnreadable);
    groups.on("updated", this.#onGroupsUpdated);
    groups.on("loadFailed", this.#onLoadFailed);
    groups.on("subscriptionEnded", this.#onSubscriptionEnded);
    groups.on("disbanded", this.#onDisbanded);
    groups.on("removed", this.#onRemoved);
    // Keeps every loaded, created, joined or imported group live until stop().
    groups.connectAll({ fallbackRelays: this.relays });
    await this.#restoreGroups();
    if (this.#stopped) return;
    this.#listenForInvites();
    try {
      await this.ensureKeyPackage();
    } catch (error) {
      this.notifyError(error);
    }
    if (this.#stopped) return;
    void this.refreshRelayLists();
  }

  /**
   * Stop background work, disconnect live groups and dispose the client; the
   * account cannot restart. Persisted state and storage stay untouched.
   */
  stop(): void {
    this.#halt();
    if (this.#disposed) return;
    this.#disposed = true;
    for (const timeline of this.#timelines.values()) timeline.dispose();
    this.#timelines.clear();
    // Releases loaded groups (and their stores) without deleting state.
    this.client.dispose();
    this.network.close();
  }

  /**
   * Delete every key package this device holds for the account: publish a
   * NIP-09 deletion (kind 5) to the relays each was published to, then drop
   * its private material. Background upkeep is halted first so nothing
   * republishes a package, and the account is stopped afterwards whatever the
   * outcome. Group memberships and local storage are left alone; the caller
   * deletes storage once this resolves.
   * @param timeoutMs - Upper bound for the relay deletions.
   * @returns One line per key package that could not be deleted from relays.
   */
  async signOut(timeoutMs = 20_000): Promise<string[]> {
    this.#halt();
    const failures: string[] = [];
    try {
      await Promise.allSettled([...this.#keyPackageWork]);
      const purge = async () => {
        for (const pkg of await this.client.keyPackages.list()) {
          try {
            await this.client.keyPackages.purge(pkg.keyPackageRef);
          } catch (error) {
            failures.push(
              `Key package ${bytesToHex(pkg.keyPackageRef).slice(0, 8)}…: ${errorText(error)}`,
            );
          }
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timed out deleting key packages")),
          timeoutMs,
        );
      });
      try {
        await Promise.race([purge(), timeout]);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      failures.push(errorText(error));
    } finally {
      this.stop();
    }
    return failures;
  }

  /** Stop background work and live groups, keeping the client usable. */
  #halt(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#abort.abort();
    this.#subscriptions.unsubscribe();
    const groups = this.client.groups;
    groups.disconnectAll();
    groups.off("unreadable", this.#onUnreadable);
    groups.off("updated", this.#onGroupsUpdated);
    groups.off("loadFailed", this.#onLoadFailed);
    groups.off("subscriptionEnded", this.#onSubscriptionEnded);
    groups.off("disbanded", this.#onDisbanded);
    groups.off("removed", this.#onRemoved);
  }

  /** A group's display name for notices, falling back to its short ID. */
  #groupLabel(groupId: Uint8Array): string {
    const group = this.findGroup(bytesToHex(groupId));
    return group ? groupName(group) : `${bytesToHex(groupId).slice(0, 8)}…`;
  }

  async #restoreGroups(): Promise<void> {
    const groups = await this.client.groups.loadAll();
    if (this.#stopped) return;
    this.groupsRestored$.next(true);
    for (const group of groups) {
      if (this.#stopped) return;
      if (group.profileSupport.kind === "unsupported") {
        this.notify(
          `"${groupName(group)}" uses an older group profile. Recreate it to continue chatting.`,
        );
      } else if (group.status === "active") {
        void retryPendingChanges(group)
          .then(({ warnings }) => warnings.forEach((w) => this.notify(w)))
          .catch((error) => this.notifyError(error));
      }
    }
  }

  /** Re-subscribe to gift-wrapped invites whenever the inbox list changes. */
  #listenForInvites(): void {
    this.#subscriptions.add(
      this.inboxRelays$
        .pipe(
          map((relays) => relaySet(relays)),
          distinctUntilChanged((a, b) => a.join(",") === b.join(",")),
          switchMap(
            (relays) =>
              new Observable<never>(() => {
                let handle: Unsubscribable | undefined;
                let closed = false;
                this.client.invites.listen(relays).then(
                  (next) => {
                    if (closed) next.unsubscribe();
                    else handle = next;
                  },
                  (err) => console.error("[marmot] invite listen failed", err),
                );
                return () => {
                  closed = true;
                  handle?.unsubscribe();
                };
              }),
          ),
        )
        .subscribe(),
    );
  }

  // --- notices ---------------------------------------------------------------

  /**
   * Show a warning or error to the user.
   * @param text - Message to show.
   * @param level - Severity; defaults to a warning.
   */
  notify(text: string, level: StatusLine["level"] = "warn"): void {
    if (this.#stopped) return;
    if (level === "error") console.error("[marmot]", text);
    const line = { id: this.#noticeSeq++, level, text, at: Date.now() };
    this.notices$.next([
      ...this.notices$.value.slice(-(MAX_NOTICES - 1)),
      line,
    ]);
  }

  /**
   * Show a failed action's error to the user.
   * @param err - Thrown value.
   */
  notifyError(err: unknown): void {
    this.notify(errorText(err), "error");
  }

  // --- history ---------------------------------------------------------------

  /**
   * The group's chat window over `group.store`, created on first use so its
   * size survives navigating away and back.
   * @param group - A loaded group.
   * @returns The group's timeline; disposed when the group unloads or the account stops.
   */
  timeline(group: AppGroup): GroupTimeline {
    let timeline = this.#timelines.get(group);
    if (!timeline) {
      timeline = new GroupTimeline(group.store, {
        onError: (error) => this.notifyError(error),
      });
      if (!this.#stopped) this.#timelines.set(group, timeline);
    }
    return timeline;
  }

  // --- relay lists and profile -----------------------------------------------

  /** Load the account's relay lists when either is still unknown. */
  async refreshRelayLists(): Promise<void> {
    try {
      await this.#ensureRelayListsLoaded();
    } catch (err) {
      this.notifyError(err);
    }
  }

  /**
   * Publish both relay lists, announcing on the old and new outbox relays.
   * @param outbox - NIP-65 outbox relays.
   * @param inbox - Kind 10050 invite inbox relays.
   */
  async saveRelayLists(outbox: string[], inbox: string[]): Promise<void> {
    const nextOutbox = relaySet(outbox);
    const nextInbox = relaySet(inbox);
    if (!nextOutbox.length)
      throw new Error("outbox (NIP-65) list needs at least one valid relay");
    if (!nextInbox.length)
      throw new Error("inbox (kind 10050) list needs at least one valid relay");
    await publishRelayLists(
      this.#publisher,
      nextOutbox,
      nextInbox,
      relaySet(nextOutbox, this.outboxRelays$.value),
    );
    this.#relayListsAuthoritative = true;
    this.outboxRelays$.next(nextOutbox);
    this.inboxRelays$.next(nextInbox);
    await this.ensureKeyPackage();
  }

  /**
   * Merge fields into the account's kind 0 profile and publish it.
   * @param fields - Profile fields; blank values are removed.
   */
  async saveProfile(fields: ProfileContent): Promise<void> {
    await publishProfile(
      this.#publisher,
      await this.requirePublishRelays(),
      fields,
    );
  }

  /**
   * Outbox relays to publish public events to, discovering them if needed.
   * @returns At least one relay.
   */
  async requirePublishRelays(): Promise<string[]> {
    await this.#ensureRelayListsLoaded();
    const relays = relaySet(this.outboxRelays$.value);
    if (!relays.length)
      throw new Error(
        "no outbox relays configured — set your relays before publishing",
      );
    return relays;
  }

  /**
   * Relays for KeyPackage publication; both relay lists must be set so invitees can reply.
   * @returns The account's outbox relays.
   */
  async requireKeyPackageRelays(): Promise<string[]> {
    const relays = await this.requirePublishRelays();
    if (!this.inboxRelays$.value.length)
      throw new Error(
        "Set your invite inbox relays in Settings before publishing a key package",
      );
    return relays;
  }

  get #publisher(): IdentityPublisher {
    return {
      signer: this.signer,
      network: this.network,
      eventStore: this.eventStore,
      pubkey: this.pubkey,
    };
  }

  /** Retry incomplete discovery; share only the in-flight request. */
  async #ensureRelayListsLoaded(): Promise<void> {
    if (
      this.#fresh ||
      (this.outboxRelays$.value.length && this.inboxRelays$.value.length)
    )
      return;
    this.#relayListsPromise ??= this.#loadRelayLists().finally(() => {
      this.#relayListsPromise = undefined;
    });
    await this.#relayListsPromise;
  }

  async #loadRelayLists(): Promise<void> {
    const hints = relaySet(this.relays, this.#lookupRelays());
    const [outbox, inbox] = await Promise.all([
      this.directory.outboxes(this.pubkey, hints),
      this.directory.welcomeInboxes(this.pubkey, hints),
    ]);
    if (this.#stopped || this.#relayListsAuthoritative) return;
    if (outbox.length) this.outboxRelays$.next(outbox);
    if (inbox.length) this.inboxRelays$.next(inbox);
  }

  // --- key packages ----------------------------------------------------------

  /**
   * Keep this browser's KeyPackage published, then retire packages left under
   * pre-0.7 device-label slots. `ensurePublished()` runs on every upkeep: it
   * replaces an expired or consumed package, retries an unpublished one with
   * the same key material, follows relay changes, and is a no-op otherwise.
   */
  ensureKeyPackage(): Promise<void> {
    const work = this.#ensureKeyPackage();
    this.#keyPackageWork.add(work);
    const done = () => this.#keyPackageWork.delete(work);
    work.then(done, done);
    return work;
  }

  async #ensureKeyPackage(): Promise<void> {
    await this.#ensureRelayListsLoaded();
    if (this.#stopped) return;
    if (!this.outboxRelays$.value.length || !this.inboxRelays$.value.length) {
      this.notify(
        "Set both outbox and invite inbox relays in Settings so others can invite you",
      );
      return;
    }
    await this.client.keyPackages.ensurePublished({
      relays: relaySet(this.outboxRelays$.value),
      identifier: this.clientId,
    });
    if (this.#stopped) return;
    const { warnings } = await retireLegacySlotKeyPackages(this.client);
    warnings.forEach((warning) => this.notify(warning));
  }
}
