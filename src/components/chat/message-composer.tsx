import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getGroupMemberPubkeys } from "@internet-privacy/marmot-ts";
import { Paperclip, SendHorizonal, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { UserName } from "@/components/user";
import { useMentionSearch } from "@/hooks/use-mention-search";
import { DEFAULT_BLOSSOM_SERVERS } from "@/lib/marmot/media";
import { useAction, useGroup, useMarmotAccount } from "@/hooks/use-marmot";
import { setGroupMediaPolicy } from "@/lib/marmot/actions/group-admin";
import { isGroupAdmin } from "@/lib/marmot/actions/guards";
import { getMessageOutbox } from "@/lib/marmot/message-outbox";
import { insertMention, mentionAtCaret } from "@/lib/profile-search";
import { cn } from "@/lib/utils";
import { MessageContent } from "./message-content";
import {
  MENTION_LISTBOX_ID,
  MentionSuggestions,
  mentionOptionId,
} from "./mention-suggestions";
import type { KeyboardEvent } from "react";
import type { ReplyTarget } from "./types";

/** One selected-but-unsent file, shown as a chip (thumbnail for images). */
function FilePreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.type.startsWith("image/")) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return (
    <div className="flex items-center gap-1.5 rounded border bg-background py-1 pr-1 pl-2 text-xs">
      {url ? (
        <img
          src={url}
          alt={file.name}
          className="size-6 rounded object-cover"
        />
      ) : (
        <Paperclip className="size-3.5 opacity-60" />
      )}
      <span className="max-w-32 truncate">{file.name}</span>
      <button
        type="button"
        onClick={onRemove}
        className="rounded p-0.5 hover:bg-accent"
        aria-label={`Remove ${file.name}`}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

/**
 * The message input form. Owns its own `text`/`files` state so keystrokes
 * re-render only this component, never the message list. Sends text via
 * `sendText` and each attachment via `sendMedia`; the attach button is gated on
 * the group's encrypted-media policy (offering admins a one-click enable).
 */
export function MessageComposer({
  groupId,
  reply,
  onClearReply,
}: {
  groupId: string;
  reply: ReplyTarget | null;
  onClearReply: () => void;
}) {
  const account = useMarmotAccount();
  const group = useGroup(groupId);
  const enableMedia = useAction((account) =>
    setGroupMediaPolicy(
      account.client,
      account.group(groupId),
      DEFAULT_BLOSSOM_SERVERS,
    ),
  );
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const draftSubmitted = useRef(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // Where the caret is, and whether the textarea has focus, for @mentions.
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // The `@` whose suggestions Escape closed; they stay closed until another.
  const [dismissed, setDismissed] = useState<number>();
  const [activeMention, setActiveMention] = useState(0);
  const pendingCaret = useRef<number | null>(null);

  useEffect(() => {
    draftSubmitted.current = false;
  }, [text, files]);

  const state = group?.state;
  const members = useMemo(
    () => (state ? [...new Set(getGroupMemberPubkeys(state))] : []),
    [state],
  );
  const typedMention = focused ? mentionAtCaret(text, caret) : undefined;
  const mention =
    typedMention && typedMention.start !== dismissed ? typedMention : undefined;
  const suggestions = useMentionSearch({
    members,
    query: mention?.query,
    pubkey: account?.pubkey,
  });
  const candidates = suggestions.candidates;
  const highlighted = Math.min(
    activeMention,
    Math.max(0, candidates.length - 1),
  );

  // Leaving the dismissed `@name` lets the next one show suggestions again.
  const typingMention = !!typedMention;
  useEffect(() => {
    if (!typingMention) setDismissed(undefined);
  }, [typingMention]);

  // A new name starts on the first suggestion.
  useEffect(() => {
    setActiveMention(0);
  }, [mention?.start, mention?.query]);

  // Put the caret after an inserted mention once the new text is rendered.
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null || !textarea.current) return;
    pendingCaret.current = null;
    textarea.current.setSelectionRange(at, at);
    setCaret(at);
  }, [text]);

  const me = account?.pubkey;
  const mediaEnabled = !!group?.groupData?.encryptedMedia;
  const isAdmin = !!me && !!group && isGroupAdmin(group, me);

  const addFiles = (incoming: FileList | File[] | null) => {
    const list = incoming ? [...incoming] : [];
    if (list.length) {
      setFiles((prev) => [...prev, ...list]);
    }
  };

  /** Replace the `@name` being typed with a NIP-27 mention of `pubkey`. */
  const chooseMention = (pubkey: string) => {
    if (!mention) return;
    const next = insertMention(text, mention, pubkey);
    pendingCaret.current = next.caret;
    setText(next.text);
  };

  const onMentionKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mention || e.nativeEvent.isComposing) return false;
    if (e.key === "Escape") {
      setDismissed(mention.start);
      return true;
    }
    if (!candidates.length) return false;
    switch (e.key) {
      case "ArrowDown":
        setActiveMention((highlighted + 1) % candidates.length);
        return true;
      case "ArrowUp":
        setActiveMention(
          (highlighted - 1 + candidates.length) % candidates.length,
        );
        return true;
      case "Enter":
      case "Tab":
        if (e.shiftKey) return false;
        chooseMention(candidates[highlighted]!.pubkey);
        return true;
    }
    return false;
  };

  const send = () => {
    if (!account || !me || draftSubmitted.current) return;
    const value = text.trim();
    if (!value && files.length === 0) return;
    // Guard repeated submission of this render's draft, without blocking later drafts.
    draftSubmitted.current = true;
    const replyTo = reply ? { id: reply.id, pubkey: reply.pubkey } : undefined;
    const outbox = getMessageOutbox(account.messageSender);
    if (files.length) {
      files.forEach((file, index) =>
        outbox.send(groupId, me, index === 0 ? value : "", replyTo, file),
      );
    } else {
      outbox.send(groupId, me, value, replyTo);
    }
    setText("");
    setFiles([]);
    onClearReply();
  };

  const onAttachClick = () => {
    if (mediaEnabled) {
      fileInput.current?.click();
    } else if (isAdmin) {
      void enableMedia.run();
    }
  };

  const canSend = !!account && !!me && (!!text.trim() || files.length > 0);

  return (
    <div
      className={cn("border-t p-2", dragging && "bg-accent/50")}
      onDragOver={(e) => {
        if (!mediaEnabled) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!mediaEnabled) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      {reply && (
        <div className="mb-2 flex items-center justify-between rounded bg-muted px-2 py-1 text-xs">
          <span className="truncate">
            Replying to{" "}
            <UserName pubkey={reply.pubkey} className="font-medium" />:{" "}
            <span className="text-muted-foreground">
              <MessageContent content={reply.content} />
            </span>
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-5"
            onClick={onClearReply}
          >
            <X className="size-3" />
          </Button>
        </div>
      )}

      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {files.map((file, i) => (
            <FilePreview
              key={`${file.name}-${i}`}
              file={file}
              onRemove={() =>
                setFiles((prev) => prev.filter((_, idx) => idx !== i))
              }
            />
          ))}
        </div>
      )}

      <div className="relative flex items-end gap-2">
        {mention && (
          <MentionSuggestions
            candidates={candidates}
            profiles={suggestions.profiles}
            status={suggestions.status}
            active={highlighted}
            onActiveChange={setActiveMention}
            onChoose={chooseMention}
          />
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <Button
          size="icon"
          variant="ghost"
          onClick={onAttachClick}
          disabled={!mediaEnabled && !isAdmin}
          title={
            mediaEnabled
              ? "Attach files"
              : isAdmin
                ? "Enable encrypted media for this group"
                : "Media isn’t enabled for this group"
          }
        >
          <Paperclip className="size-4" />
        </Button>
        <Textarea
          ref={textarea}
          value={text}
          aria-label="Message"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={!!mention}
          aria-controls={mention ? MENTION_LISTBOX_ID : undefined}
          aria-activedescendant={
            mention && candidates.length
              ? mentionOptionId(highlighted)
              : undefined
          }
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPaste={(e) => {
            if (!mediaEnabled) return;
            const pasted = [...e.clipboardData.files];
            if (pasted.length) {
              e.preventDefault();
              addFiles(pasted);
            }
          }}
          onKeyDown={(e) => {
            if (onMentionKey(e)) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder="Type a message…"
          rows={1}
          className="max-h-32 min-h-9 resize-none"
        />
        <Button
          size="icon"
          aria-label="Send message"
          onClick={() => void send()}
          disabled={!canSend}
        >
          <SendHorizonal className="size-4" />
        </Button>
      </div>
    </div>
  );
}
