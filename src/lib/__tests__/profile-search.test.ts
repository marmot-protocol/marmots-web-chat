import { describe, expect, test } from "vitest";
import { PrivateKeyAccount } from "applesauce-accounts/accounts";
import { ChatMessageFactory } from "applesauce-common/factories";
import { nprofileEncode, npubEncode } from "applesauce-core/helpers/pointers";

import {
  cleanText,
  directProfileTarget,
  insertMention,
  memberMatches,
  mentionAtCaret,
  mentionLabel,
  mergeCandidates,
  normalizeMemberQuery,
  npubShort,
  profileName,
  profileNip05,
} from "@/lib/profile-search";

// Adapted from the marmot-ts TUI's member-search and profile-picker tests.
// Profiles here are parsed kind 0 content, as `eventStore.profile()` gives it.

/**
 * Members' pubkeys, from real secret keys so that, as in a chat, no two are
 * alike in their first characters. ME has no profile.
 */
const [ME, ALICE, JOHN, JOJO, JIM, NATALIA, ZOE, BOB1, BOB2] =
  await Promise.all(
    ["01", "02", "03", "04", "05", "06", "07", "08", "09"].map((byte) =>
      PrivateKeyAccount.fromKey(byte.repeat(32)).signer.getPublicKey(),
    ),
  );
const members = [ME, ALICE, JOHN, JOJO, JIM, NATALIA, ZOE];

const profiles = new Map<string, unknown>([
  [ALICE, { display_name: "Alice", nip05: "alice@example.com" }],
  [JOHN, { name: "john", display_name: "John Smith" }],
  [JOJO, { name: "jojo", display_name: "Jojo" }],
  [JIM, { name: "jim", display_name: "Jim" }],
  [NATALIA, { name: "natalia", display_name: "Natalia" }],
  [ZOE, { name: "zoe", display_name: "Zoë" }],
]);

/** Who `query` finds, best first, among `members`. */
const find = (query: string, who: readonly string[] = members) =>
  memberMatches(who, profiles, query);

describe("memberMatches", () => {
  test("lists the best matches first", () => {
    expect(find("jo")).toEqual([JOJO, JOHN]);
    expect(find("nat")[0]).toBe(NATALIA);
  });

  test("a typo at the start of a name still finds it ahead of a close match inside another", () => {
    expect(find("alis")).toEqual([ALICE, NATALIA]);
  });

  test("tolerates one wrong character in a name of four or more letters", () => {
    expect(find("jimm")).toEqual([JIM]);
    expect(find("johny")).toEqual([JOHN]);
  });

  test("a shorter name has to match exactly", () => {
    expect(find("jim")).toEqual([JIM]);
    expect(find("jmi")).toEqual([]);
  });

  test("ignores accents and letter case", () => {
    expect(find("zoe")).toEqual([ZOE]);
    expect(find("NATALIA")).toEqual([NATALIA]);
  });

  test("finds a member by NIP-05, whole or in part", () => {
    expect(find("alice@example.com")).toEqual([ALICE]);
    expect(find("example.com")).toEqual([ALICE]);
  });

  test("finds a member by npub or hex key, with or without a prefix", () => {
    const npub = npubEncode(ALICE);
    expect(find(npub)).toEqual([ALICE]);
    expect(find(`nostr:${npub}`)).toEqual([ALICE]);
    expect(find(ALICE)).toEqual([ALICE]);
    expect(find(ALICE.slice(0, 8))).toEqual([ALICE]);
    expect(find(npub.slice(0, 12))).toEqual([ALICE]);
  });

  test("a key fragment too short to tell members apart finds nobody", () => {
    expect(find("npub")).toEqual([]);
    expect(find("npub1")).toEqual([]);
    expect(find("nostr:")).toEqual([]);
    expect(find("a")).not.toContain(ME);
    expect(find("a")).toContain(ALICE);
  });

  test("a member with no profile is found only by key", () => {
    expect(find("me")).toEqual([]);
    expect(find(ME.slice(0, 12))).toEqual([ME]);
  });

  test("an empty query lists every member, in member order", () => {
    expect(find("")).toEqual(members);
    expect(find("", [])).toEqual([]);
  });

  test("members who share a NIP-05 are both found", () => {
    const twins = new Map<string, unknown>([
      ...profiles,
      [BOB1, { nip05: "bob@twins.example" }],
      [BOB2, { nip05: "bob@twins.example" }],
    ]);
    expect(
      memberMatches([...members, BOB1, BOB2], twins, "bob@twins.example"),
    ).toEqual([BOB1, BOB2]);
  });
});

describe("a member whose profile is filled in wrongly", () => {
  const finds = (content: unknown, query: string) =>
    memberMatches([ALICE], new Map([[ALICE, content]]), query);

  test("is still found by the fields that are text", () => {
    expect(finds({ display_name: 123, name: "alice" }, "alice")).toEqual([
      ALICE,
    ]);
    expect(
      finds({ display_name: "Alice", name: 123, nip05: false }, "alice"),
    ).toEqual([ALICE]);
  });

  test("is found only by key when nothing in it is text", () => {
    for (const content of [
      { display_name: 123 },
      { display_name: {}, name: [] },
      5,
      "bob",
      null,
      [1, 2],
    ]) {
      expect(finds(content, "alice")).toEqual([]);
      expect(finds(content, "")).toEqual([ALICE]);
    }
  });
});

describe("normalizeMemberQuery", () => {
  test("is lower case without a leading nostr: or npub1", () => {
    expect(normalizeMemberQuery(" Nostr:NPUB1abc ")).toBe("abc");
    expect(normalizeMemberQuery("npub1")).toBe("");
    expect(normalizeMemberQuery(" Bob ")).toBe("bob");
  });
});

describe("mergeCandidates", () => {
  const MAX = "4c".repeat(32);
  const GIGI = "5d".repeat(32);

  test("members who match come first, then ranked people not among them", () => {
    expect(
      mergeCandidates({ ranked: [GIGI, MAX], matches: [ALICE, JIM], members }),
    ).toEqual([
      { pubkey: ALICE, source: "member", member: true },
      { pubkey: JIM, source: "member", member: true },
      { pubkey: GIGI, source: "ranked", member: false },
      { pubkey: MAX, source: "ranked", member: false },
    ]);
  });

  test("someone both ranked and a member is listed once, with the members", () => {
    expect(
      mergeCandidates({ ranked: [MAX, ALICE], matches: [ALICE], members }),
    ).toEqual([
      { pubkey: ALICE, source: "member", member: true },
      { pubkey: MAX, source: "ranked", member: false },
    ]);
  });

  test("a member the service ranked but who didn't match is still marked", () => {
    expect(
      mergeCandidates({ ranked: [MAX, ALICE], matches: [JIM], members }).map(
        ({ pubkey, member }) => [pubkey, member],
      ),
    ).toEqual([
      [JIM, true],
      [MAX, false],
      [ALICE, true],
    ]);
  });

  test("a typed key comes first, once", () => {
    expect(
      mergeCandidates({
        direct: ALICE,
        ranked: [ALICE],
        matches: [ALICE],
        members,
      }),
    ).toEqual([{ pubkey: ALICE, source: "direct", member: true }]);
  });
});

describe("directProfileTarget", () => {
  test("resolves hex keys, npubs and nprofiles to a hex pubkey", () => {
    expect(directProfileTarget(ALICE)).toBe(ALICE);
    expect(directProfileTarget(ALICE.toUpperCase())).toBe(ALICE);
    expect(directProfileTarget(npubEncode(JIM))).toBe(JIM);
    expect(directProfileTarget(`nostr:${npubEncode(JIM)}`)).toBe(JIM);
    expect(
      directProfileTarget(
        nprofileEncode({ pubkey: JIM, relays: ["wss://relay.example.com"] }),
      ),
    ).toBe(JIM);
  });

  test("never a name or a NIP-05", () => {
    expect(directProfileTarget("max")).toBeNull();
    expect(directProfileTarget("bob@example.com")).toBeNull();
    expect(directProfileTarget("")).toBeNull();
  });
});

describe("mentionAtCaret", () => {
  test("is the name after an @ the caret ends, even an empty one", () => {
    expect(mentionAtCaret("@max", 4)).toEqual({ start: 0, query: "max" });
    expect(mentionAtCaret("hey @gigi", 9)).toEqual({ start: 4, query: "gigi" });
    expect(mentionAtCaret("hey @", 5)).toEqual({ start: 4, query: "" });
    // Only what is before the caret counts.
    expect(mentionAtCaret("hey @gigi, look", 7)).toEqual({
      start: 4,
      query: "gi",
    });
    expect(mentionAtCaret("a\n@jo", 5)).toEqual({ start: 2, query: "jo" });
  });

  test("is undefined unless the caret ends a mention", () => {
    expect(mentionAtCaret("hey @gigi, look", 15)).toBeUndefined();
    expect(mentionAtCaret("hey @gigi ", 10)).toBeUndefined();
    expect(mentionAtCaret("bob@example.com", 15)).toBeUndefined();
    expect(mentionAtCaret("hey max", 7)).toBeUndefined();
    expect(mentionAtCaret("@@max", 5)).toBeUndefined();
  });
});

describe("insertMention", () => {
  const mention = `nostr:${npubEncode(ALICE)}`;

  test("replaces the typed @name with a NIP-27 npub mention and a space", () => {
    const text = "hey @gigi";
    expect(insertMention(text, mentionAtCaret(text, 9)!, ALICE)).toEqual({
      text: `hey ${mention} `,
      caret: `hey ${mention} `.length,
    });
    expect(insertMention("@", { start: 0, query: "" }, ALICE).text).toBe(
      `${mention} `,
    );
  });

  test("keeps the rest of the message, reusing a space that follows", () => {
    const text = "hi @gi there";
    const result = insertMention(text, mentionAtCaret(text, 6)!, ALICE);
    expect(result.text).toBe(`hi ${mention} there`);
    expect(result.caret).toBe(`hi ${mention} `.length);
  });

  test("adds a space before text that follows directly", () => {
    const text = "@gi,";
    expect(insertMention(text, mentionAtCaret(text, 3)!, ALICE).text).toBe(
      `${mention} ,`,
    );
  });
});

describe("a sent mention", () => {
  test("carries a p tag for the person mentioned (ChatMessageFactory)", async () => {
    const { text } = insertMention("hey @al", { start: 4, query: "al" }, ALICE);
    const draft = await ChatMessageFactory.create(text);
    expect(draft.content).toBe(`hey nostr:${npubEncode(ALICE)} `);
    expect(draft.tags).toContainEqual(["p", ALICE]);
  });
});

describe("labels", () => {
  test("cleanText keeps one plain line and cuts long text without splitting a character", () => {
    expect(cleanText("  Alice\n\t Ames \u001b[31m ")).toBe("Alice Ames [31m");
    expect(cleanText("a‮b")).toBe("ab");
    expect(cleanText("x".repeat(40), 5)).toBe("xxxx…");
    expect(cleanText("😀".repeat(4), 3)).toBe("😀😀…");
  });

  test("profileName is the display name, else the name, under either spelling", () => {
    expect(profileName({ display_name: "Alice Ames", name: "alice" })).toBe(
      "Alice Ames",
    );
    expect(profileName({ name: "alice" })).toBe("alice");
    expect(profileName({ displayName: "Al" })).toBe("Al");
    expect(profileName({ username: "al" })).toBe("al");
    expect(profileName({ display_name: 123, name: "alice" })).toBe("alice");
    expect(profileName({ display_name: "   " })).toBe("");
    expect(profileName(undefined)).toBe("");
    expect(profileName("bob")).toBe("");
  });

  test("mentionLabel never uses a NIP-05 and falls back to a short npub", () => {
    expect(
      mentionLabel(
        { display_name: "Max Payne", name: "max", nip05: "max@payne.io" },
        ALICE,
      ),
    ).toBe("Max Payne");
    expect(mentionLabel({ nip05: "max@payne.io" }, ALICE)).toBe(
      npubShort(ALICE),
    );
    expect(mentionLabel(undefined, ALICE)).toBe(npubShort(ALICE));
  });

  test("profileNip05 only takes a well-formed identifier", () => {
    expect(profileNip05({ nip05: "alice@example.com" })).toBe(
      "alice@example.com",
    );
    expect(profileNip05({ nip05: "https://mallory.example" })).toBe("");
    expect(profileNip05({ nip05: 0 })).toBe("");
  });
});
