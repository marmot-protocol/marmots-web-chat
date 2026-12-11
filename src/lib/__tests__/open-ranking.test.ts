import { describe, expect, test } from "vitest";

import {
  ProfileSearch,
  parseRankingUrl,
  searchMethods,
  type RankingClient,
  type RankingMethod,
} from "@/lib/open-ranking";

// Adapted from the marmot-ts TUI's profile-search tests. The setting is held
// by `rankingService$` / `rankingMethod$` here, so file persistence isn't tested.

const ME = "01".repeat(32);
const ALICE = "a1".repeat(32);
const BOB = "b2".repeat(32);
const CAROL = "c3".repeat(32);
const SERVICE = "https://ranking.example.com";
const OTHER = "https://other.example.com";

const GLOBAL: RankingMethod = {
  id: "global",
  name: "Global PageRank",
  description: "Ranks the whole network.",
  pov: false,
};
const WOT: RankingMethod = {
  id: "wot",
  name: "Web of Trust",
  description: "Ranks from your point of view.",
  pov: true,
};

/**
 * A stand-in for the Open Ranking client that records what it is asked and
 * answers searches from a table. No request leaves the process.
 */
function fakeService(
  options: {
    results?: Record<string, string[]>;
    fail?: "search" | "methods" | "all";
    hang?: boolean;
  } = {},
) {
  const searches: {
    client: string;
    query: string;
    limit: number | undefined;
    algorithm?: string;
    pov?: string;
  }[] = [];
  const asked: string[] = [];
  const createClient = (provider: string): RankingClient => ({
    provider,
    discover: async () => {
      asked.push(provider);
      if (options.fail === "methods" || options.fail === "all") {
        throw new Error("connection refused");
      }
      return { "/search/pubkeys": [GLOBAL, WOT] };
    },
    userSearch: async (query, limit, requestOptions = {}) => {
      searches.push({ client: provider, query, limit, ...requestOptions });
      if (options.hang) return new Promise(() => {});
      if (options.fail === "search" || options.fail === "all") {
        throw new Error("connection refused");
      }
      return (options.results?.[query] ?? []).map((pubkey, rank) => ({
        pubkey,
        rank,
      }));
    },
  });
  return { searches, asked, createClient };
}

function open(options: Parameters<typeof fakeService>[0] = {}) {
  const service = fakeService(options);
  const search = new ProfileSearch({
    createClient: service.createClient,
    timeoutMs: 50,
  });
  return { search, service };
}

describe("parseRankingUrl", () => {
  test("accepts an http(s) address, adding https:// and dropping a trailing slash", () => {
    expect(parseRankingUrl("ranking.example.com")).toBe(SERVICE);
    expect(parseRankingUrl(" https://ranking.example.com/api/ ")).toBe(
      "https://ranking.example.com/api",
    );
    expect(parseRankingUrl("http://localhost:3000")).toBe(
      "http://localhost:3000",
    );
  });

  test("rejects anything but a plain http(s) base address", () => {
    const accepted = [
      "",
      "wss://relay.example.com",
      "ftp://ranking.example.com",
      "not an address",
      "https://user:pw@ranking.example.com",
      "https://bob@ranking.example.com",
      "user:pw@ranking.example.com",
      "https://@ranking.example.com",
      "ranking.example.com?query=1",
      "https://ranking.example.com/?a=1",
      "https://ranking.example.com/#top",
      "ranking.example.com/#top",
    ].filter((text) => parseRankingUrl(text) !== null);
    expect(accepted).toEqual([]);
  });
});

describe("searchMethods", () => {
  test("keeps the well-formed methods for searching people, filling in what they leave out", () => {
    expect(
      searchMethods({
        "/stats/pubkey": [GLOBAL],
        "/search/pubkeys": [
          { id: "swift", pov: false, name: "Swift", description: "Fast." },
          { id: "bare" },
        ],
      }),
    ).toEqual([
      { id: "swift", pov: false, name: "Swift", description: "Fast." },
      { id: "bare", pov: false, name: "", description: "" },
    ]);
  });

  test("ignores malformed entries, and a service without the search endpoint", () => {
    expect(searchMethods(null)).toEqual([]);
    expect(searchMethods({})).toEqual([]);
    expect(searchMethods({ "/search/pubkeys": "global" })).toEqual([]);
    expect(
      searchMethods({
        "/search/pubkeys": [
          null,
          "global",
          { name: "no id" },
          { id: "" },
          GLOBAL,
        ],
      }),
    ).toEqual([GLOBAL]);
  });
});

describe("ProfileSearch", () => {
  test("starts with search off, asking nothing", async () => {
    const { search, service } = open();

    expect(search.providerUrl).toBe("");
    expect(search.method).toBe("");
    expect(await search.search("max", ME)).toEqual([]);
    expect(service.searches).toEqual([]);
  });

  test("uses a saved address at once, sending only the trimmed term", async () => {
    const { search, service } = open({ results: { max: [ALICE, BOB] } });

    search.use(` ${SERVICE}/ `, "");
    expect(search.providerUrl).toBe(SERVICE);
    expect(await search.search(" max ", ME)).toEqual([ALICE, BOB]);
    expect(service.searches).toEqual([
      { client: SERVICE, query: "max", limit: 12 },
    ]);
  });

  test("an empty or invalid address turns search off", async () => {
    const { search, service } = open({ results: { max: [ALICE] } });
    search.use(SERVICE, GLOBAL.id);
    await search.search("max");

    search.use("   ", GLOBAL.id);
    expect(search.providerUrl).toBe("");
    expect(search.method).toBe("");
    expect(await search.search("max")).toEqual([]);

    search.use("wss://relay.example.com", "");
    expect(search.providerUrl).toBe("");
    expect(service.searches).toHaveLength(1);
  });

  test("a blank term asks nothing", async () => {
    const { search, service } = open();
    search.use(SERVICE, "");

    expect(await search.search("  ")).toEqual([]);
    expect(service.searches).toEqual([]);
  });

  test("keeps the service's ranking, dropping repeats and keys that aren't pubkeys", async () => {
    const { search } = open({
      results: {
        gigi: [BOB, ALICE, "not-a-pubkey", BOB, CAROL, ALICE.toUpperCase()],
      },
    });
    search.use(SERVICE, "");

    expect(await search.search("gigi")).toEqual([BOB, ALICE, CAROL]);
  });

  test("drops results that aren't pubkeys at all", async () => {
    const search = new ProfileSearch({
      createClient: (provider) => ({
        provider,
        discover: async () => ({}),
        userSearch: async () =>
          [{ pubkey: null }, {}, null, { pubkey: ALICE }] as never,
      }),
      timeoutMs: 50,
    });
    search.use(SERVICE, "");

    expect(await search.search("max")).toEqual([ALICE]);
  });

  test("rejects when the service can't be reached", async () => {
    const { search } = open({ fail: "all" });
    search.use(SERVICE, "");

    await expect(search.search("max")).rejects.toThrow(
      "The search service didn't respond.",
    );
  });

  test("rejects when the service never answers", async () => {
    const { search } = open({ hang: true });
    search.use(SERVICE, "");

    await expect(search.search("max")).rejects.toThrow(
      "The search service didn't respond.",
    );
  });

  test("a new address gets a new client; the same address keeps it", async () => {
    const created: string[] = [];
    const service = fakeService();
    const search = new ProfileSearch({
      createClient: (provider) => {
        created.push(provider);
        return service.createClient(provider);
      },
      timeoutMs: 50,
    });

    search.use(SERVICE, "");
    search.use(SERVICE, GLOBAL.id);
    search.use(OTHER, "");
    expect(created).toEqual([SERVICE, OTHER]);
  });
});

describe("ProfileSearch ranking method", () => {
  test("a personalized method is sent with the account's pubkey", async () => {
    const { search, service } = open({ results: { max: [ALICE] } });
    search.use(SERVICE, WOT.id);

    expect(await search.search("max", ME)).toEqual([ALICE]);
    await search.search("gigi", ME);
    expect(service.searches).toEqual([
      { client: SERVICE, query: "max", limit: 12, algorithm: "wot", pov: ME },
      { client: SERVICE, query: "gigi", limit: 12, algorithm: "wot", pov: ME },
    ]);
    // The service is asked for its methods only once.
    expect(service.asked).toEqual([SERVICE]);
  });

  test("a global method is asked for without a point of view", async () => {
    const { search, service } = open();
    search.use(SERVICE, GLOBAL.id);
    await search.search("max", ME);

    expect(service.searches[0]).toEqual({
      client: SERVICE,
      query: "max",
      limit: 12,
      algorithm: "global",
    });
  });

  test("a method the service doesn't offer falls back to its default", async () => {
    const { search, service } = open();
    search.use(SERVICE, "retired");
    await search.search("max", ME);

    expect(service.searches[0]).toEqual({
      client: SERVICE,
      query: "max",
      limit: 12,
    });
    expect(search.method).toBe("retired");
  });

  test("a personalized method without a pubkey falls back to the default", async () => {
    const { search, service } = open();
    search.use(SERVICE, WOT.id);

    await search.search("max");
    await search.search("max", ME);
    expect(service.searches.map((s) => [s.algorithm, s.pov])).toEqual([
      [undefined, undefined],
      ["wot", ME],
    ]);
  });

  test("lists a service's methods, its default first, asking it only once", async () => {
    const { search, service } = open();
    search.use(SERVICE, "");

    expect(await search.methods()).toEqual([GLOBAL, WOT]);
    expect(await search.methods()).toEqual([GLOBAL, WOT]);
    expect(await search.methods(OTHER)).toEqual([GLOBAL, WOT]);
    expect(service.asked).toEqual([SERVICE, OTHER]);
    expect(await new ProfileSearch().methods()).toEqual([]);
  });

  test("while the service can't be asked for its methods, searches use its default and each call asks again", async () => {
    const { search, service } = open({
      results: { max: [ALICE] },
      fail: "methods",
    });
    search.use(SERVICE, WOT.id);

    await expect(search.methods()).rejects.toThrow(
      "The search service didn't respond.",
    );
    expect(await search.search("max", ME)).toEqual([ALICE]);
    expect(service.searches[0]?.algorithm).toBeUndefined();
    expect(service.asked).toHaveLength(2);
  });
});
