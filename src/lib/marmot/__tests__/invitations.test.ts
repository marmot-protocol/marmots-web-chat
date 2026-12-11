import type { NostrEvent } from "applesauce-core/helpers/event";
import { ADDRESSABLE_KEY_PACKAGE_KIND } from "@internet-privacy/marmot-ts";
import { describe, expect, it, vi } from "vitest";

import { KeyPackageDiscovery } from "@/lib/marmot/invitations";

const PUBKEY = "11".repeat(32);
function publication(id: string, slot: string, created_at = 100): NostrEvent {
  return {
    id: id.repeat(64),
    pubkey: PUBKEY,
    kind: ADDRESSABLE_KEY_PACKAGE_KIND,
    content: "",
    tags: [["d", slot]],
    created_at,
    sig: "",
  };
}

function deletion(slot: string, created_at: number): NostrEvent {
  return {
    id: "d".repeat(64),
    pubkey: PUBKEY,
    kind: 5,
    content: "",
    tags: [
      ["k", String(ADDRESSABLE_KEY_PACKAGE_KIND)],
      ["a", `${ADDRESSABLE_KEY_PACKAGE_KIND}:${PUBKEY}:${slot}`],
    ],
    created_at,
    sig: "",
  };
}

function fixture(events: NostrEvent[]) {
  const directory = {
    resolveNip05: vi.fn(async () => ({
      pubkey: PUBKEY,
      relays: ["wss://hint.test"],
    })),
    outboxes: vi.fn(async () => ["wss://outbox.test"]),
    welcomeInboxes: vi.fn(async () => ["wss://inbox.test"]),
  };
  const network = { request: vi.fn(async () => events) };
  const discovery = new KeyPackageDiscovery({
    directory,
    network,
    relays: ["wss://bootstrap.test"],
    lookupRelays: () => [],
    signal: new AbortController().signal,
    log: vi.fn(),
  });
  return { directory, network, discovery };
}

describe("KeyPackage discovery", () => {
  it("offers one current package per device found on the queried relays", async () => {
    const newest = publication("a", "current", 101);
    const older = publication("b", "current", 100);
    const { discovery, network } = fixture([older, newest]);
    expect((await discovery.load(PUBKEY)).events).toEqual([newest]);
    expect(network.request).toHaveBeenCalledWith(
      ["wss://outbox.test/"],
      [
        { kinds: [ADDRESSABLE_KEY_PACKAGE_KIND], authors: [PUBKEY] },
        {
          kinds: [5],
          authors: [PUBKEY],
          "#k": [String(ADDRESSABLE_KEY_PACKAGE_KIND)],
        },
      ],
      { waitForAuth: false },
    );
  });

  it("breaks timestamp ties by event ID rather than arrival order", async () => {
    const winner = publication("a", "device");
    const other = publication("b", "device");
    for (const events of [
      [other, winner],
      [winner, other],
    ]) {
      const { discovery } = fixture(events);
      expect((await discovery.load(PUBKEY)).events).toEqual([winner]);
    }
  });

  it("skips device slots deleted with NIP-09", async () => {
    const kept = publication("a", "kept", 100);
    const { discovery } = fixture([
      kept,
      publication("b", "deleted", 100),
      deletion("deleted", 100),
    ]);
    expect((await discovery.load(PUBKEY)).events).toEqual([kept]);
  });
});
