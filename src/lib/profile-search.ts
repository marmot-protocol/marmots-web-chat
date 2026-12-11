import {
  normalizeToPubkey,
  npubEncode,
} from "applesauce-core/helpers/pointers";
import Fuse, {
  type FuseOptionKey,
  type FuseResult,
  type IFuseOptions,
} from "fuse.js";

// Ported from the marmot-ts TUI (tui/src/helpers/member-search.ts,
// profile-picker.ts and profile-search.ts): finding a chat's members by name
// for an @mention, labelling people, and writing the NIP-27 mention.

/**
 * The fields of a kind 0 that say who a person is. `displayName` and
 * `username` are the older spellings of `display_name` and `name`.
 */
export type ProfileField =
  "display_name" | "displayName" | "name" | "username" | "nip05";

/**
 * What a profile's `field` says when it is text, else "".
 *
 * The content of a kind 0 is untrusted and can hold anything (a number for a
 * name, an array for the whole content), so every field is checked here once
 * for everything that shows it.
 * @param profile - Parsed kind 0 content, as `eventStore.profile()` gives it.
 * @param field - The field to read.
 * @returns The field's text, or "".
 */
export function profileField(profile: unknown, field: ProfileField): string {
  if (profile === null || typeof profile !== "object") return "";
  const value = (profile as Record<string, unknown>)[field];
  return typeof value === "string" ? value : "";
}

/** A short, human npub label. */
export function npubShort(pubkey: string): string {
  const npub = npubEncode(pubkey);
  return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
}

/** How long a person's name may be in a label. */
const LABEL_LENGTH = 32;

/** Control and formatting characters: bidi overrides, zero-width joins. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;

/**
 * Text from a profile or a ranking service, which is untrusted: one plain
 * line without control or formatting characters, at most `max` characters
 * long, that never cuts a character in two.
 * @param text - Untrusted text.
 * @param max - Longest result, in characters.
 * @returns The cleaned text.
 */
export function cleanText(text: string, max = LABEL_LENGTH): string {
  const plain = text.replace(/\s+/g, " ").replace(UNPRINTABLE, "").trim();
  const characters = Array.from(plain);
  return characters.length > max
    ? `${characters.slice(0, max - 1).join("")}…`
    : plain;
}

/** A NIP-05 internet identifier, `name@domain`. */
const NIP05 = /^[^@\s/]+@[^@\s/]+$/;

/** Whether `value` is shaped like a NIP-05 internet identifier, `name@domain`. */
export function isNip05(value: string): boolean {
  return NIP05.test(value);
}

/**
 * A profile's name as it can be shown: its display name, else its name, under
 * either spelling. "" when none says anything, so a caller can fall back to
 * the key.
 * @param profile - Parsed kind 0 content.
 * @returns The cleaned name, or "".
 */
export function profileName(profile: unknown): string {
  return (
    cleanText(profileField(profile, "display_name")) ||
    cleanText(profileField(profile, "displayName")) ||
    cleanText(profileField(profile, "name")) ||
    cleanText(profileField(profile, "username"))
  );
}

/**
 * How a message names a person it mentions: display name, else name, else a
 * short npub. Never a NIP-05: after an `@`, `@max@payne.io` reads as an
 * address rather than a person.
 * @param profile - Parsed kind 0 content, if known.
 * @param pubkey - The person's hex pubkey.
 * @returns A label for the mention.
 */
export function mentionLabel(profile: unknown, pubkey: string): string {
  return profileName(profile) || npubShort(pubkey);
}

/**
 * A well-formed NIP-05 the profile declares, cleaned, or "".
 * @param profile - Parsed kind 0 content.
 * @returns The identifier, or "".
 */
export function profileNip05(profile: unknown): string {
  const identity = cleanText(profileField(profile, "nip05"));
  return isNip05(identity) ? identity : "";
}

/** A member of the chat with the text their kind 0 profile gives them. */
interface MemberRecord {
  pubkey: string;
  /** The npub without its constant `npub1` prefix, which every member shares. */
  npub: string;
  name?: string;
  displayName?: string;
  nip05?: string;
}

const KEYS: FuseOptionKey<MemberRecord>[] = [
  { name: "displayName", weight: 1 },
  { name: "name", weight: 0.9 },
  { name: "nip05", weight: 0.6 },
  // The keys find a member who has no usable profile, or one whose key was pasted.
  { name: "npub", weight: 0.3 },
  { name: "pubkey", weight: 0.3 },
];

const OPTIONS: IFuseOptions<MemberRecord> = {
  keys: KEYS,
  // At 0.3 a term of four or more characters tolerates one wrong character;
  // a shorter term has to match exactly.
  threshold: 0.3,
  // Names are short, so a match is as good anywhere in one.
  ignoreLocation: true,
  ignoreDiacritics: true,
  minMatchCharLength: 1,
  // Tells which field matched, which is how key-only matches are recognised.
  includeMatches: true,
};

/** Shorter than this a term can only match by key, and every key starts alike. */
const MIN_KEY_TERM = 4;
const KEY_FIELDS = new Set(["npub", "pubkey"]);

/** How many members one search lists at most. */
const RESULT_LIMIT = 50;

/**
 * A search over the members of a chat: by display name, name, NIP-05, npub or
 * hex key. A member without a profile can be found only by key. Build it
 * again when the members or their profiles change.
 * @param members - Members' hex pubkeys.
 * @param profiles - Parsed kind 0 content by pubkey.
 * @returns A Fuse index for {@link searchMembers}.
 */
export function indexMembers(
  members: readonly string[],
  profiles: ReadonlyMap<string, unknown>,
): Fuse<MemberRecord> {
  return new Fuse(
    members.map((pubkey): MemberRecord => {
      const text = (field: ProfileField) =>
        profileField(profiles.get(pubkey), field).trim();
      const name = text("name");
      return {
        pubkey,
        npub: npubEncode(pubkey).slice(5),
        name: name || undefined,
        displayName:
          text("display_name") || text("displayName") || name || undefined,
        nip05: text("nip05") || undefined,
      };
    }),
    OPTIONS,
  );
}

/**
 * `query` as the index stores it: lower case, without a leading `nostr:` or
 * `npub1`, so `nostr:npub1abc…` finds the same member as `abc…`.
 * @param query - What was typed.
 * @returns The normalized term.
 */
export function normalizeMemberQuery(query: string): string {
  return query
    .trim()
    .toLowerCase()
    .replace(/^nostr:/, "")
    .replace(/^npub1/, "");
}

/**
 * The pubkeys of the members `query` finds, best match first. A name or
 * NIP-05 that starts with the query outranks an equally close match further
 * inside one. An empty query lists every member, in member order; a query
 * that names only a key has to be long enough to tell members apart.
 * @param index - From {@link indexMembers}.
 * @param query - What was typed after the `@`.
 * @returns Matching pubkeys, best first.
 */
export function searchMembers(
  index: Fuse<MemberRecord>,
  query: string,
): string[] {
  if (!query.trim()) return index.getIndex().docs.map(({ pubkey }) => pubkey);
  const term = normalizeMemberQuery(query);
  if (!term) return [];
  const results = index.search(term, { limit: RESULT_LIMIT });
  const matchesFromStart = (result: FuseResult<MemberRecord>) =>
    result.matches?.some(
      ({ indices, key }) => !KEY_FIELDS.has(key ?? "") && indices[0]?.[0] === 0,
    );
  // Fuse keeps its best results by score alone, so re-rank after it.
  return [
    ...results.filter(matchesFromStart),
    ...results.filter((result) => !matchesFromStart(result)),
  ]
    .filter(
      (result) =>
        term.length >= MIN_KEY_TERM ||
        (result.matches ?? []).some(({ key }) => !KEY_FIELDS.has(key ?? "")),
    )
    .map(({ item }) => item.pubkey);
}

/**
 * The members of a chat that `query` finds, best match first.
 * @param members - Members' hex pubkeys.
 * @param profiles - Parsed kind 0 content by pubkey.
 * @param query - What was typed after the `@`.
 * @returns Matching pubkeys, best first.
 */
export function memberMatches(
  members: readonly string[],
  profiles: ReadonlyMap<string, unknown>,
  query: string,
): string[] {
  return searchMembers(indexMembers(members, profiles), query);
}

/** Where the mention suggestions found a person. */
export type CandidateSource = "direct" | "member" | "ranked";

/** One person the mention suggestions offer, once. */
export type ProfileCandidate = {
  pubkey: string;
  source: CandidateSource;
  /** True when the person is a member of this chat. */
  member: boolean;
};

/**
 * The suggestion rows, each person once: a typed key first, then the members
 * who match in the order they were found, then everyone the ranking service
 * listed who isn't among them, in rank order.
 * @param options.direct - A pubkey the query names directly, if any.
 * @param options.matches - Members who match, best first.
 * @param options.ranked - The ranking service's results, best first.
 * @param options.members - Everyone in the chat.
 * @returns The candidates in display order.
 */
export function mergeCandidates(options: {
  direct?: string | null;
  matches: readonly string[];
  ranked: readonly string[];
  members: readonly string[];
}): ProfileCandidate[] {
  const inChat = new Set(options.members);
  const seen = new Set<string>();
  const candidates: ProfileCandidate[] = [];
  const blocks: [CandidateSource, readonly string[]][] = [
    ["direct", options.direct ? [options.direct] : []],
    ["member", options.matches],
    ["ranked", options.ranked],
  ];
  for (const [source, pubkeys] of blocks) {
    for (const pubkey of pubkeys) {
      if (seen.has(pubkey)) continue;
      seen.add(pubkey);
      candidates.push({ pubkey, source, member: inChat.has(pubkey) });
    }
  }
  return candidates;
}

/**
 * The hex pubkey `text` names directly (a hex key, npub or nprofile, with or
 * without `nostr:`), or null when it names none.
 * @param text - What was typed after the `@`.
 * @returns A hex pubkey, or null.
 */
export function directProfileTarget(text: string): string | null {
  return normalizeToPubkey(text.trim().replace(/^nostr:/i, ""));
}

/** An `@name` being typed: where its `@` is and the name after it. */
export type MentionQuery = { start: number; query: string };

/**
 * The `@name` the caret sits at the end of, or undefined when there is none.
 * The `@` must start the text or follow whitespace, so `bob@example.com` is
 * never a mention.
 * @param text - The draft.
 * @param caret - The caret's offset in `text`.
 * @returns The mention being typed, or undefined.
 */
export function mentionAtCaret(
  text: string,
  caret: number,
): MentionQuery | undefined {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  if (!match) return undefined;
  const query = match[1] ?? "";
  return { start: caret - query.length - 1, query };
}

/**
 * `text` with the `@name` at `mention` replaced by a `nostr:npub…` mention
 * (NIP-27) of `pubkey`, followed by a space so the message can carry on.
 * @param text - The draft.
 * @param mention - The `@name` being replaced, from {@link mentionAtCaret}.
 * @param pubkey - Hex pubkey of the person mentioned.
 * @returns The new draft and the caret offset just after the mention.
 */
export function insertMention(
  text: string,
  mention: MentionQuery,
  pubkey: string,
): { text: string; caret: number } {
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.start + mention.query.length + 1);
  const inserted = `nostr:${npubEncode(pubkey)}`;
  // Reuse a space that already follows, so editing inside a sentence stays tidy.
  const gap = /^\s/.test(after) ? "" : " ";
  const caret = before.length + inserted.length + 1;
  return { text: `${before}${inserted}${gap}${after}`, caret };
}
