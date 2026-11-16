import type { NostrEvent } from "applesauce-core/helpers";
import type { NostrNetworkInterface } from "@internet-privacy/marmot-ts/client";
import type { Lifetime } from "@internet-privacy/marmot-ts/mls";
import { EMPTY } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ensureDeviceKeyPackage,
  hasDeviceKeyPackage,
} from "@/lib/marmot/actions/key-packages";
import { isCurrentDevicePackage } from "@/lib/marmot/key-packages";
import { makeTestClient } from "./helpers";

const SLOT = "ab".repeat(32);
const RELAYS = ["wss://relay.test/"];
const NOW = 1_800_000_000n;

async function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Number(NOW) * 1000);
  const events: NostrEvent[] = [];
  const network: NostrNetworkInterface = {
    publish: async (relays, event) => {
      events.push(event);
      return Object.fromEntries(
        relays.map((relay) => [relay, { ok: true, from: relay }]),
      );
    },
    request: async () => [],
    subscription: () => EMPTY,
    getUserInboxRelays: async () => RELAYS,
  };
  const client = makeTestClient(network, { clientId: SLOT });
  await client.keyPackages.create({ identifier: SLOT, relays: RELAYS });
  const [pkg] = await client.keyPackages.list();
  return { client, pkg, events, network };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("device KeyPackage lifetime", () => {
  it("does not skip upkeep after a real package expires", async () => {
    const { client, pkg, events } = await fixture();
    expect(await hasDeviceKeyPackage(client, SLOT)).toBe(true);
    vi.setSystemTime(Date.now() + 90 * 24 * 60 * 60 * 1000);
    expect(isCurrentDevicePackage(pkg, SLOT)).toBe(false);
    expect(await hasDeviceKeyPackage(client, SLOT)).toBe(false);
    expect(await ensureDeviceKeyPackage(client, SLOT, RELAYS)).toBe(true);
    expect(await hasDeviceKeyPackage(client, SLOT)).toBe(true);
    expect(events.filter((event) => event.kind === 30443)).toHaveLength(2);
    expect(
      await client.keyPackages.getPrivateKey(pkg.keyPackageRef),
    ).not.toBeNull();
    expect(await ensureDeviceKeyPackage(client, SLOT, RELAYS)).toBe(false);
    expect(events.filter((event) => event.kind === 30443)).toHaveLength(2);
  });

  const cases: [string, Lifetime | undefined, boolean][] = [
    ["notBefore", { notBefore: NOW, notAfter: NOW + 100n }, true],
    ["notAfter", { notBefore: NOW - 100n, notAfter: NOW }, true],
    ["not yet valid", { notBefore: NOW + 1n, notAfter: NOW + 100n }, false],
    ["expired", { notBefore: NOW - 100n, notAfter: NOW - 1n }, false],
    ["reversed", { notBefore: NOW + 1n, notAfter: NOW - 1n }, false],
    ["maximum range", { notBefore: NOW, notAfter: NOW + 7_261_200n }, true],
    ["oversized range", { notBefore: NOW, notAfter: NOW + 7_261_201n }, false],
    ["missing", undefined, false],
  ];

  it.each(cases)("checks %s lifetime", async (_name, lifetime, expected) => {
    const { pkg } = await fixture();
    const candidate = {
      ...pkg,
      publicPackage: {
        ...pkg.publicPackage,
        leafNode: {
          ...pkg.publicPackage.leafNode,
          lifetime: lifetime ?? pkg.publicPackage.leafNode.lifetime,
        },
      },
    };
    if (!lifetime)
      Reflect.deleteProperty(candidate.publicPackage.leafNode, "lifetime");
    expect(isCurrentDevicePackage(candidate, SLOT)).toBe(expected);
  });

  it("does not confuse publication age with signed lifetime validity", async () => {
    const { client, pkg } = await fixture();
    vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(isCurrentDevicePackage(pkg, SLOT)).toBe(true);
    expect(await ensureDeviceKeyPackage(client, SLOT, RELAYS)).toBe(false);
  });

  it("propagates replacement transport failures without deleting the old bundle", async () => {
    const { client, pkg, network } = await fixture();
    vi.setSystemTime(Date.now() + 90 * 24 * 60 * 60 * 1000);
    vi.spyOn(network, "publish").mockRejectedValue(new Error("offline"));
    await expect(ensureDeviceKeyPackage(client, SLOT, RELAYS)).rejects.toThrow(
      "offline",
    );
    expect(
      await client.keyPackages.getPrivateKey(pkg.keyPackageRef),
    ).not.toBeNull();
    expect(await hasDeviceKeyPackage(client, SLOT)).toBe(false);
  });
});
