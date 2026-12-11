import { useEffect, useState } from "react";
import type { HistoricalMediaAttachment } from "@internet-privacy/marmot-ts";

import {
  downloadHistoricalV1Attachment,
  isHistoricalV1Attachment,
} from "@/lib/marmot/media";
import { useMarmotAccount } from "./use-marmot";

export type MediaState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; objectUrl: string; mediaType: string; size: number }
  | { status: "error"; error: string };

/**
 * Download + decrypt one attachment for display, exposing it as an object URL.
 * Current attachments come from `client.media.download()`, which reads the
 * client's media cache first and caches what it downloads; historical v1
 * attachments use the app's compatibility path. The effect keys on the rumor
 * ID and attachment index so re-renders do not download again. Object URLs are
 * revoked and downloads cancelled on cleanup.
 * @param groupId - Owning group.
 * @param attachment - Parsed attachment reference.
 * @param attachmentIndex - Position among the message's `imeta` tags.
 * @param rumorId - Inner rumor ID of the carrying message.
 * @param enabled - Download only once true (after delivery, or on request).
 * @returns Idle, loading, ready, or unavailable media state.
 * @example const media = useGroupMedia(groupId, attachment, 0, message.id);
 */
export function useGroupMedia(
  groupId: string,
  attachment: HistoricalMediaAttachment,
  attachmentIndex: number,
  rumorId: string,
  enabled = true,
): MediaState {
  const account = useMarmotAccount();
  const [state, setState] = useState<MediaState>({ status: "idle" });

  useEffect(() => {
    const group = account?.findGroup(groupId);
    if (!account || !group || !enabled) {
      setState({ status: "idle" });
      return;
    }
    const abort = new AbortController();
    let cancelled = false;
    let objectUrl: string | undefined;
    setState({ status: "loading" });
    const download = isHistoricalV1Attachment(attachment)
      ? downloadHistoricalV1Attachment(
          account.client,
          group,
          attachment,
          rumorId,
          abort.signal,
        )
      : account.client.media
          .download(groupId, rumorId, attachmentIndex, {
            signal: abort.signal,
          })
          .then((file) => file.data);
    download
      .then((data) => {
        if (cancelled) return;
        const blob = new Blob([data as BlobPart], {
          type: attachment.mediaType,
        });
        objectUrl = URL.createObjectURL(blob);
        setState({
          status: "ready",
          objectUrl,
          mediaType: attachment.mediaType,
          size: data.byteLength,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setState({
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, groupId, rumorId, attachmentIndex, enabled]);

  return state;
}
