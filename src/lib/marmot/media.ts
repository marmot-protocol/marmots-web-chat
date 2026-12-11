import {
  BLOSSOM_LOCATOR_KIND,
  deriveMediaEncryptionKeyV1,
  decryptMediaFileV1,
  mediaSourceStateToken,
  type HistoricalMediaAttachment,
  type MediaSendFile,
} from "@internet-privacy/marmot-ts";

import type { AppGroup, AppMarmotClient } from "@/lib/marmot/types";

/** Suggested Blossom servers when enabling encrypted media on a group. */
export const DEFAULT_BLOSSOM_SERVERS = ["https://blossom.primal.net"];

/** The 0.9 app's download cap, kept for historical v1 attachments only. */
const HISTORICAL_V1_MAX_BYTES = 32 * 1024 * 1024;

/** Best-effort `<width>x<height>` render hint for an image file. */
async function imageDimensions(file: File): Promise<string | undefined> {
  if (!file.type.startsWith("image/")) return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const dim = `${bitmap.width}x${bitmap.height}`;
    bitmap.close();
    return dim;
  } catch {
    return undefined;
  }
}

/**
 * Describe a browser file for `client.media.send()`, adding an image size hint.
 * @param file - File picked or dropped by the user.
 * @returns The file with its name, media type and optional dimensions.
 */
export async function toMediaSendFile(file: File): Promise<MediaSendFile> {
  return {
    data: file,
    filename: file.name,
    type: file.type || "application/octet-stream",
    dim: await imageDimensions(file),
  };
}

/**
 * Whether an attachment uses the pre-0.7 `encrypted-media-v1` format.
 * @param attachment - Parsed historical or current attachment.
 * @returns True for v1 attachments, which `client.media` reports as invalid.
 */
export function isHistoricalV1Attachment(
  attachment: HistoricalMediaAttachment,
): boolean {
  return attachment.version === "encrypted-media-v1";
}

/**
 * Download and decrypt a historical `encrypted-media-v1` attachment.
 *
 * marmot-ts gap: `client.media` only reads encrypted-media-v2 attachments, so
 * v1 files sent by older releases are decrypted here from a retained MLS state.
 * This works only while the group still retains the message's source state.
 * @param client - The account's Marmot client (its Blossom transport is reused).
 * @param group - Group the message belongs to.
 * @param attachment - A v1 attachment parsed from the message.
 * @param rumorId - Inner rumor ID, used to find the authenticated source state.
 * @param signal - Cancels the download.
 * @returns The verified plaintext.
 */
export async function downloadHistoricalV1Attachment(
  client: AppMarmotClient,
  group: AppGroup,
  attachment: HistoricalMediaAttachment,
  rumorId: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (attachment.version !== "encrypted-media-v1")
    throw new Error("Not a historical v1 attachment");
  const sourceParent = await group.session.mediaSourceForRumor(rumorId);
  const source = sourceParent
    ? [group.state, ...group.session.retainedStates()].find(
        (state) => mediaSourceStateToken(state) === sourceParent,
      )
    : undefined;
  if (!source)
    throw new Error(
      "This historical attachment's source keys are no longer available",
    );
  const key = await deriveMediaEncryptionKeyV1(
    source,
    group.ciphersuite,
    attachment,
  );
  const combinedSignal = AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(30_000),
  ]);
  let lastError: unknown;
  for (const locator of attachment.locators) {
    if (locator.kind !== BLOSSOM_LOCATOR_KIND) continue;
    try {
      const encrypted = await client.media.transport.fetch({
        url: locator.value,
        signal: combinedSignal,
        maxBytes: HISTORICAL_V1_MAX_BYTES,
      });
      combinedSignal.throwIfAborted();
      return decryptMediaFileV1(encrypted, key, attachment);
    } catch (error) {
      lastError = error;
      combinedSignal.throwIfAborted();
    }
  }
  throw lastError ?? new Error("No available historical media locator");
}
