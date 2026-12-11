import { memo, useEffect, useRef, useState } from "react";
import { Download, FileWarning, ImageIcon } from "lucide-react";
import {
  safeMediaFilename,
  type HistoricalMediaAttachment,
} from "@internet-privacy/marmot-ts";

import { cn } from "@/lib/utils";
import { useGroupMedia } from "@/hooks/use-group-media";

/** How long a saved file's object URL is kept before it is revoked. */
const SAVE_RELEASE_DELAY_MS = 10_000;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function aspectRatio(dim?: string): string | undefined {
  if (!dim) return undefined;
  const [w, h] = dim.split("x").map((n) => Number.parseInt(n, 10));
  return w > 0 && h > 0 ? `${w} / ${h}` : undefined;
}

/**
 * Renders one decrypted attachment: images load inline (click to open full
 * size); other files, which may be up to 512 MiB, download only when clicked
 * and are saved under {@link safeMediaFilename}. Decryption/transport is
 * handled by {@link useGroupMedia}.
 */
export const MediaAttachmentView = memo(function MediaAttachmentView({
  groupId,
  attachment,
  attachmentIndex,
  rumorId,
  pending,
  mine,
}: {
  groupId: string;
  attachment: HistoricalMediaAttachment;
  attachmentIndex: number;
  rumorId: string;
  pending?: boolean;
  mine: boolean;
}) {
  const isImage = attachment.mediaType.startsWith("image/");
  const [requested, setRequested] = useState(false);
  const media = useGroupMedia(
    groupId,
    attachment,
    attachmentIndex,
    rumorId,
    !pending && (isImage || requested),
  );
  const saveLink = useRef<HTMLAnchorElement>(null);
  const saved = useRef(false);
  const filename = safeMediaFilename(attachment);

  // Save a requested file once its download finishes, then return to idle so
  // the decrypted blob (up to 512 MiB) is released. The short delay lets the
  // browser start reading the object URL before it is revoked.
  useEffect(() => {
    if (isImage || !requested || media.status !== "ready" || saved.current)
      return;
    saved.current = true;
    saveLink.current?.click();
    const release = setTimeout(() => {
      saved.current = false;
      setRequested(false);
    }, SAVE_RELEASE_DELAY_MS);
    return () => clearTimeout(release);
  }, [isImage, requested, media.status]);

  if (media.status === "idle" && !isImage) {
    return (
      <button
        type="button"
        disabled={pending}
        onClick={() => setRequested(true)}
        className={cn(
          "flex w-full items-center gap-2 border px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-60",
          mine ? "border-primary-foreground/30" : "border-foreground/20",
        )}
      >
        <Download className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{filename}</span>
      </button>
    );
  }

  if (media.status === "loading" || media.status === "idle") {
    return (
      <div
        className={cn(
          "flex items-center gap-2 px-3 py-2 text-xs",
          mine ? "bg-primary-foreground/10" : "bg-background/50",
        )}
        style={
          isImage ? { aspectRatio: aspectRatio(attachment.dim) } : undefined
        }
      >
        <ImageIcon className="size-4 shrink-0 animate-pulse" />
        <span className="truncate opacity-70">Loading {filename}…</span>
      </div>
    );
  }

  if (media.status === "error") {
    return (
      <div className="flex items-center gap-2 bg-destructive/10 px-3 py-2 text-xs text-destructive">
        <FileWarning className="size-4 shrink-0" />
        <span className="truncate">
          Couldn’t load {filename}: {media.error}
        </span>
      </div>
    );
  }

  if (isImage) {
    return (
      <a
        href={media.objectUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="block"
      >
        <img
          src={media.objectUrl}
          alt={filename}
          className="max-h-80 max-w-full object-contain"
          style={{ aspectRatio: aspectRatio(attachment.dim) }}
        />
      </a>
    );
  }

  return (
    <a
      ref={saveLink}
      href={media.objectUrl}
      download={filename}
      className={cn(
        "flex items-center gap-2 border px-3 py-2 text-sm hover:bg-accent",
        mine ? "border-primary-foreground/30" : "border-foreground/20",
      )}
    >
      <Download className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{filename}</span>
      <span className="shrink-0 text-xs opacity-70">
        {formatBytes(media.size)}
      </span>
    </a>
  );
});
