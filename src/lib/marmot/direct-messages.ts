import {
  getGroupMemberPubkeys,
  getMarmotGroupView,
} from "@internet-privacy/marmot-ts/core";

import type { AppGroup } from "@/lib/marmot/types";

// App convention, not a protocol feature: marmot has no notion of a direct
// message. A DM is a group of exactly two people who are both admins. If the
// peer leaves or is demoted, the group simply shows up as a group.

/**
 * A group's distinct admin pubkeys. A disbanded group has no `groupData`, so
 * its admins are read from the retained group state instead.
 * @param group - Loaded group.
 * @returns Hex pubkeys of the group's admins.
 */
export function groupAdmins(group: AppGroup): string[] {
  let admins = group.groupData?.adminPubkeys;
  if (!admins) {
    try {
      admins = getMarmotGroupView(group.state)?.adminPubkeys;
    } catch {}
  }
  return [...new Set(admins ?? [])];
}

/**
 * A group's distinct member pubkeys (several devices of one person count once).
 * A disbanded group's snapshot lists no members, so they are read from the
 * retained group state instead.
 * @param group - Loaded group.
 * @returns Hex pubkeys of the group's members.
 */
export function groupMembers(group: AppGroup): string[] {
  let members: readonly string[] = group.snapshot.members;
  if (!members.length) {
    try {
      members = getGroupMemberPubkeys(group.state);
    } catch {}
  }
  return [...new Set(members)];
}

/**
 * Whether a group is a direct message: exactly two distinct admins, one or two
 * members (the second may not have joined yet), and every member an admin.
 * @param group - Loaded group, active or closed.
 * @returns True for direct messages.
 */
export function isDirectMessage(group: AppGroup): boolean {
  const admins = groupAdmins(group);
  if (admins.length !== 2) return false;
  const members = groupMembers(group);
  if (members.length < 1 || members.length > 2) return false;
  return members.every((pubkey) => admins.includes(pubkey));
}

/**
 * The other person in a direct message: the admin who is not `me`.
 * @param group - Loaded group.
 * @param me - The account's hex pubkey.
 * @returns The peer's hex pubkey, or undefined when the group is not a DM.
 */
export function dmPeer(group: AppGroup, me: string): string | undefined {
  if (!isDirectMessage(group)) return undefined;
  const others = groupAdmins(group).filter((pubkey) => pubkey !== me);
  return others.length === 1 ? others[0] : undefined;
}

/**
 * An active direct message with `peer`, if this account already has one.
 * @param groups - Loaded groups.
 * @param me - The account's hex pubkey.
 * @param peer - The other person's hex pubkey.
 * @returns The first matching active DM, or undefined.
 */
export function findDirectMessage(
  groups: readonly AppGroup[],
  me: string,
  peer: string,
): AppGroup | undefined {
  return groups.find(
    (group) => group.status === "active" && dmPeer(group, me) === peer,
  );
}
