# Marmot integration

Start with [setup.ts](./setup.ts): it constructs the library client with the
account signer, relay adapter, and durable stores. The UI then uses that
`MarmotClient` directly through the hooks in `src/hooks/use-marmot.tsx`.
[account.ts](./account.ts) runs only the background work no library owns, and
[actions/](./actions) holds stateless helpers for APIs marmot-ts does not have yet.
The app doubles as a check that the client has everything a full chat UI needs.

## Library APIs first

| Concern                                   | API used here                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| Event kinds                               | Applesauce `kinds` and Marmot's exported kind constants                     |
| Chat and NIP-C7 replies                   | `ChatMessageFactory`, then `toRumor(signer)`                                |
| Reactions                                 | `ReactionFactory`, then `toRumor(signer)`                                   |
| Profile events                            | `ProfileFactory`                                                            |
| Relay normalization                       | `relaySet()`                                                                |
| Public event verification and replacement | Shared `EventStore`                                                         |
| Private message history                   | `group.store` (applesauce `AsyncRumorStore`)                                |
| Group state and membership                | `group.groupData`, `Proposals`, `client.groups.commit()`                    |
| Disbanded / removed groups                | `group.status`, `terminalTombstone`, `client.groups.destroy()`              |
| Live groups and invitations               | `client.groups.connectAll()` / `disconnectAll()`, `client.invites.listen()` |
| Media send, download and cache            | `client.media.send()` / `download()`, the client's `mediaCache`             |
| Saving attachments                        | `safeMediaFilename()`                                                       |
| Media servers                             | `Proposals.proposeSetMediaEndpoints()`                                      |
| KeyPackage publication                    | `client.keyPackages.ensurePublished()`                                      |
| Invite candidates (one per device)        | `selectCurrentKeyPackages()` (applies NIP-09 slot deletions)                |
| Slot validation                           | `validateKeyPackageSlot()`                                                  |
| Stream cancellation and stale reads       | RxJS `takeUntil()` and `switchMap()`                                        |

Keep protocol rules, serialization, cryptography, convergence, and relay retry
policy in the libraries. This folder supplies browser storage, application
routing choices, UI state, and compatibility for this app's existing data.

Group hooks subscribe to the library's `changed` events and read its stable
`group.snapshot` / `client.groups.snapshot` values with `useSyncExternalStore`.
The library owns per-group listener management; the app does not mirror it.

## File guide

- **setup.ts** — composition root; the only integration module that imports app
  settings and shared Nostr singletons. Supply changing lookup settings through
  a callback so the account runtime does not depend on those globals. It opens
  the account's `database` (`indexedDBDatabase`, one IndexedDB database per
  account plus one per group under `marmot:<pubkey>`) and `mediaCache`
  (`indexedDBMediaCache`, decrypted downloads), and runs the v0.9 migration
  before the client opens them.
- **account.ts** — `MarmotAccount`: start once, stop when switching accounts. It
  publishes a fresh account's relay lists and profile, keeps this browser's
  KeyPackage published, keeps every group live (`connectAll()` before
  `loadAll()`; `stop()` calls `disconnectAll()` then `client.dispose()`), listens
  to the invite inbox, owns per-group chat window sizes, and collects background
  warnings (including `loadFailed`, and `disbanded` / `removed` group events) in
  `notices$`. It holds no group registry or
  UI snapshot: groups come from `client.groups`.
  `signOut()` halts upkeep, waits for in-flight key-package work, `purge()`s
  every key package this device holds (kind 5 to its publication relays), then
  stops. It does not leave groups.
- **account-storage.ts** — `deleteAccountStorage(pubkey)` drops every
  IndexedDB database and `localStorage` key under `marmot:<pubkey>`. Sign-out
  (`signOut()` in `src/lib/accounts.ts`) runs `MarmotAccount.signOut()`, removes
  the account and its key from the account list, then calls this.
- **actions/** — stateless `(client, group, …)` functions used by components via
  `useAction`. Most exist because of a library gap listed below.
  `forgetGroup()` (group-admin.ts) is a guard over `client.groups.destroy()`: it
  deletes a disbanded, removed or older-profile group's messages, media and
  state from this device without publishing anything, and refuses groups the
  account can still leave. `guards.ts` reads a disbanded group's name from its
  retained state (`groupData` is null after disband) and who disbanded it from
  `group.session.terminalTombstone`.
- **direct-messages.ts** — the app's direct-message convention. Marmot has no
  notion of a DM, so this is not a library gap: a group is a DM when it has
  exactly two distinct admins, one or two members (the peer may not have
  joined yet) and every member is an admin. `groupAdmins()` / `groupMembers()`
  fall back to the retained state for disbanded groups, so a disbanded DM
  stays a DM; `dmPeer()` is the admin who isn't this account. Nothing is
  stored locally: if the peer leaves or is demoted, the group is shown as a
  group. `createDirectMessage()` (actions/invites.ts) founds an unnamed group
  with the peer's device as invitee and extra admin; the sidebar's "Direct
  messages" / "Groups" tabs (`sidebarTab$`) split the list by this rule, and
  DMs hide Invite and Promote/Demote so they don't silently become groups.
- **types.ts** — concrete client/group types and display contracts.
- **network.ts / relay-auth.ts** — Applesauce v7 implementation of
  `NostrNetworkInterface`, with operation-scoped NIP-42 and cancellation.
- **discovery.ts / invitations.ts** — NIP-05 and relay-list discovery, then public
  KeyPackage lookup. `selectCurrentKeyPackages()` picks each device's current
  package from what the queried relays returned, after their slot deletions.
- **key-packages.ts / key-package-slot.ts** — this browser's persistent publication
  slot, display summaries, and compatibility with the app's older slot names.
- **media.ts** — browser image metadata for `client.media.send()`, and explicit
  reading of historical v1 attachments.
- **timeline.ts** — a growing chat window over `group.store.timeline()`. The
  store applies new messages, fork retractions and disappearing-message expiry
  live; the app only owns the window size. Loading older messages re-queries
  with a larger limit instead of a timestamp cursor, so messages sharing a
  boundary second are never skipped. The store is read only while observed.
- **message-outbox.ts** — optimistic UI rows and retry state. These rows never enter
  the public EventStore. Text retries reuse the prepared rumor; media retries
  call `client.media.send()` again with the retained file, so a failed or stale
  upload is re-encrypted. A media row is dropped once the library stores it.
- **migrate-v09.ts** — one-time copy of an account's 0.9 LocalForage database
  (`marmot:<pubkey>`) into its 0.10 `database`. The legacy database is opened
  read-only without a version, so it is never upgraded or given new stores. A
  `localStorage` marker (`marmot:<pubkey>:migrated-v0.10`) is written before
  copying starts; a started run is never repeated, because a re-run would
  restore key packages and invites the client has since deleted.
- **`__tests__/`** — unit and protocol integration tests, shared test helpers,
  and a disposable 0.7.0 migration fixture. Tests use local transports and stores.

## marmot-ts API gaps

Each helper below wraps something a chat UI needs that marmot-ts 0.10 does not
provide. They are candidates to move upstream; once one lands, delete the helper
and call the library.

| Gap                                                                         | App code                                                                    |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| No chat message, NIP-C7 reply, or reaction send helpers                     | `actions/messages.ts`                                                       |
| No rename, promote/demote, remove-member, or media-policy helpers           | `actions/group-admin.ts`                                                    |
| `groups.leave()` does not hand over admin first                             | `leaveGroup()`                                                              |
| `groups.invite()` takes one KeyPackage and does not aggregate Welcome fails | `inviteKeyPackages()`                                                       |
| Founding `pendingWelcomes` are in memory only                               | `createGroup()` / `retryFoundingWelcome()` warn; retry is lost after reload |
| Publish results from `retryPendingPublication()` need interpretation        | `retryPendingChanges()`                                                     |
| No KeyPackage discovery for another user, NIP-05, or relay-list publishing  | `invitations.ts`, `discovery.ts`, `actions/identity.ts`                     |
| `client.media` cannot read historical `encrypted-media-v1` attachments      | `media.ts` `downloadHistoricalV1Attachment()`                               |
| Async generators / EventEmitters only, no Observables                       | `useAsyncIterable`, RxJS in `account.ts`                                    |

## Boundaries worth preserving

Public signed events go to the shared `EventStore`. MLS-authenticated unsigned
messages live in each group's `group.store`, written only by the library; do not
add signatures or cast rumors into signed events.

Backfill failures, timeouts, and account cancellation must reject. Resolving an
empty request means the relay has no more events in that window and can advance
its durable cursor. Bounded pages count verified, distinct events.

`client.media` owns encryption, upload to every policy server, the stale-state
guard, per-message media keys and the verified cache; attachments are addressed
by message ID and `imeta` index. Blobs may be up to 512 MiB with per-transfer
timeouts, so the chat loads images inline but downloads other files only on
request. Historical v1 support is compatibility code, not a model for new sends.

`ensurePublished()` keeps this browser's slot published: it replaces expired or
consumed packages, retries failed publications and follows relay changes. Old
private bundles remain for delayed Welcomes.

The `client_nonce` tag is app-specific: it keeps two identical text messages sent
in one second from having the same rumor ID (media messages differ by their
`imeta` tags). The app's legacy-slot retirement and
historical media handling are migration policy, not library requirements.

## Scope and validation

Message queries are answered by the library's `database`; for large histories,
improve its indexing upstream instead of adding caching or query logic to the
app. Apps sharing durable state
between browser tabs must also coordinate a single writer; this sample does not
yet implement cross-tab locking.

Run `pnpm test`, `pnpm exec tsc -b`, and `pnpm build`. Integration tests exercise
real library clients through create/invite/join, admin handover, media across
restart, a 0.7.0 group fixture carried through the v0.9 migration, and
byte-identical pending-commit retries.
