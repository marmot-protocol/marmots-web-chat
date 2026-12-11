import { PrivateKeySigner } from "applesauce-signers";
import { MarmotClient, memoryDatabase } from "@internet-privacy/marmot-ts";
import type {
  MarmotClientOptions,
  NostrNetworkInterface,
} from "@internet-privacy/marmot-ts/client";

/**
 * Construct a real client with an isolated in-memory database for integration
 * tests. Pass the same `database` (and `signer`) to simulate a restart.
 * @param network - Local transport the client publishes to and reads from.
 * @param overrides - Client options replacing the test defaults.
 * @returns A client that has not connected any groups.
 */
export function makeTestClient(
  network: NostrNetworkInterface,
  overrides: Partial<MarmotClientOptions> = {},
) {
  const local = new PrivateKeySigner();
  // Deliberately hide raw key access, as a NIP-07 / NIP-46 signer would.
  const signer = {
    getPublicKey: () => local.getPublicKey(),
    signEvent: local.signEvent.bind(local),
    nip44: local.nip44,
  };
  return new MarmotClient({
    signer,
    network,
    clientId: "bb".repeat(32),
    database: memoryDatabase(),
    ...overrides,
  });
}
