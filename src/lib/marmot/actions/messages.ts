import { kinds } from "applesauce-core/helpers/event";
import {
  ChatMessageFactory,
  ReactionFactory,
} from "applesauce-common/factories";
import { toRumor } from "applesauce-common/operations/gift-wrap";
import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import { StaleMediaPreparationError } from "@internet-privacy/marmot-ts";
import { createApplicationMessageIntent } from "@internet-privacy/marmot-ts/client";

import { requireActiveGroup } from "@/lib/marmot/actions/guards";
import { toMediaSendFile } from "@/lib/marmot/media";
import type { AppGroup, AppMarmotClient } from "@/lib/marmot/types";

// marmot-ts gap: the library sends application rumors but has no helpers for
// chat messages, NIP-C7 replies, or reactions; applesauce factories build them.

/** A message being replied to or reacted to. */
export interface MessageTarget {
  id: string;
  pubkey: string;
}

/**
 * Send a chat message (kind 9), optionally as a NIP-C7 reply.
 * @param client - The account's Marmot client.
 * @param group - Active group.
 * @param text - Message content.
 * @param replyTo - Optional parent message.
 * @param onPrepared - Receives the rumor before it is published.
 */
export async function sendText(
  client: AppMarmotClient,
  group: AppGroup,
  text: string,
  replyTo?: MessageTarget,
  onPrepared?: (rumor: Rumor) => void,
): Promise<void> {
  requireActiveGroup(group);
  // `client_nonce` keeps identical messages sent in one second distinct.
  let message = ChatMessageFactory.create(text).modifyPublicTags((tags) => [
    ...tags,
    ["client_nonce", crypto.randomUUID()],
  ]);
  if (replyTo)
    message = message.replyTo({ id: replyTo.id, author: replyTo.pubkey });
  const rumor = await message.then(toRumor(group.signer));
  onPrepared?.(rumor);
  await client.groups.send(group.id, createApplicationMessageIntent(rumor));
}

/**
 * Thrown by {@link sendMedia} when the message was stored locally but its
 * publish failed. Sending again would upload the file and post a second copy,
 * so callers must not retry it.
 */
export class MediaStoredUnpublishedError extends Error {
  /** ID of the stored message. */
  readonly messageId: string;

  constructor(messageId: string, cause: unknown) {
    super(
      `Media message was saved locally but publishing failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = "MediaStoredUnpublishedError";
    this.messageId = messageId;
  }
}

/** Hex SHA-256 of a file, matching an attachment's `plaintext_sha256`. */
async function fileSha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Encrypt and upload a file to every Blossom server in the group's media
 * policy, then send a kind 9 message carrying its `imeta` tag. The library
 * caches the sent file, so it displays without downloading it again.
 *
 * A failure before the message is stored (including
 * `StaleMediaPreparationError`) can be retried by calling this again with the
 * same file. If the message was stored but its publish failed, this throws
 * {@link MediaStoredUnpublishedError} instead, because a retry would post a
 * duplicate.
 *
 * marmot-ts gap: `client.media.send()` does not report whether a failed send
 * already stored its message, so this watches `group.store` for it.
 * @param client - The account's Marmot client.
 * @param group - Active group with an encrypted-media policy.
 * @param file - Attachment to upload.
 * @param caption - Optional message text.
 * @param replyTo - Optional parent message.
 * @returns The sent message's rumor ID.
 */
export async function sendMedia(
  client: AppMarmotClient,
  group: AppGroup,
  file: File,
  caption?: string,
  replyTo?: MessageTarget,
): Promise<string> {
  requireActiveGroup(group);
  let message = ChatMessageFactory.create(caption);
  if (replyTo)
    message = message.replyTo({ id: replyTo.id, author: replyTo.pubkey });
  const draft = await message;
  const stored: Rumor[] = [];
  const watch = group.store.insert$.subscribe((rumor) => {
    if (
      rumor.kind === kinds.ChatMessage &&
      rumor.tags.some((t) => t[0] === "imeta")
    )
      stored.push(rumor);
  });
  try {
    const { messageId } = await client.media.send(
      group.id,
      [await toMediaSendFile(file)],
      { caption: draft.content, tags: draft.tags },
    );
    return messageId;
  } catch (error) {
    if (error instanceof StaleMediaPreparationError || stored.length === 0)
      throw error;
    const hash = await fileSha256(file);
    const match = stored.find((rumor) =>
      rumor.tags.some(
        (t) => t[0] === "imeta" && t.includes(`plaintext_sha256 ${hash}`),
      ),
    );
    if (!match) throw error;
    throw new MediaStoredUnpublishedError(match.id, error);
  } finally {
    watch.unsubscribe();
  }
}

/**
 * Publish a text rumor previously handed to `onPrepared`, keeping its ID.
 * @param client - The account's Marmot client.
 * @param group - Active group.
 * @param rumor - Rumor previously handed to `onPrepared`.
 */
export async function sendPreparedMessage(
  client: AppMarmotClient,
  group: AppGroup,
  rumor: Rumor,
): Promise<void> {
  requireActiveGroup(group);
  await client.groups.send(group.id, createApplicationMessageIntent(rumor));
}

/**
 * React to a chat message with an emoji (kind 7).
 * @param client - The account's Marmot client.
 * @param group - Active group.
 * @param target - Message being reacted to.
 * @param emoji - Reaction content.
 */
export async function sendReaction(
  client: AppMarmotClient,
  group: AppGroup,
  target: MessageTarget,
  emoji: string,
): Promise<void> {
  requireActiveGroup(group);
  const rumor = await ReactionFactory.create(
    { ...target, kind: kinds.ChatMessage },
    emoji,
  ).then(toRumor(group.signer));
  await client.groups.send(group.id, createApplicationMessageIntent(rumor));
}
