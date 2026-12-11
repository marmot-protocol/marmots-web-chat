import { BehaviorSubject } from "rxjs";
import { kinds, type Rumor } from "applesauce-core/helpers/event";

import {
  MediaStoredUnpublishedError,
  type MessageTarget,
} from "@/lib/marmot/actions/messages";

/** Group-ID-addressed message sends, bound to one account. */
export interface MessageSender {
  sendText(
    groupId: string,
    text: string,
    replyTo?: MessageTarget,
    onPrepared?: (rumor: Rumor) => void,
  ): Promise<void>;
  sendMedia(
    groupId: string,
    file: File,
    caption?: string,
    replyTo?: MessageTarget,
  ): Promise<string>;
  sendPreparedMessage(groupId: string, rumor: Rumor): Promise<void>;
}

/** Local delivery information for one outgoing message, scoped to its account. */
export interface OutgoingMessage {
  key: string;
  groupId: string;
  message: Rumor;
  submittedAt: number;
  status: "sending" | "sent" | "failed";
  error?: string;
  fileName?: string;
  retry: () => void;
}

/**
 * Tracks independent sends without placing optimistic messages in an EventStore.
 * A text send keeps its prepared rumor so a retry reuses the same ID. A media
 * send has no rumor until `client.media.send()` resolves: its row is a local
 * placeholder, a retry encrypts and uploads the retained file again, and the
 * row is dropped once the library has stored the message in the group's
 * history. That includes a send whose message was stored but not published
 * (`MediaStoredUnpublishedError`): retrying it would post a duplicate.
 */
export class MessageOutbox {
  readonly messages$ = new BehaviorSubject<OutgoingMessage[]>([]);

  private readonly sender: MessageSender;

  constructor(sender: MessageSender) {
    this.sender = sender;
  }

  /** Enqueue one text or media message immediately; failures remain available to retry. */
  send(
    groupId: string,
    pubkey: string,
    content: string,
    replyTo?: { id: string; pubkey: string },
    file?: File,
  ): void {
    const key = crypto.randomUUID();
    const submittedAt = Date.now() / 1000;
    let rumor: Rumor | undefined;
    const update = (patch: Partial<OutgoingMessage>) => {
      this.messages$.next(
        this.messages$.value.map((entry) =>
          entry.key === key ? { ...entry, ...patch } : entry,
        ),
      );
    };
    const prepared = (value: Rumor) => {
      rumor = value;
      update({ message: value });
    };
    const run = async () => {
      update({ status: "sending", error: undefined });
      try {
        if (file) {
          await this.sender.sendMedia(
            groupId,
            file,
            content || undefined,
            replyTo,
          );
          // The library stored the message, so the timeline now shows it.
          this.messages$.next(
            this.messages$.value.filter((entry) => entry.key !== key),
          );
          return;
        }
        if (rumor) await this.sender.sendPreparedMessage(groupId, rumor);
        else await this.sender.sendText(groupId, content, replyTo, prepared);
        update({ status: "sent" });
      } catch (error) {
        if (error instanceof MediaStoredUnpublishedError) {
          console.warn(error.message);
          this.messages$.next(
            this.messages$.value.filter((entry) => entry.key !== key),
          );
          return;
        }
        update({
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    const retry = () => {
      if (
        this.messages$.value.find((entry) => entry.key === key)?.status !==
        "failed"
      )
        return;
      void run();
    };
    this.messages$.next([
      ...this.messages$.value,
      {
        key,
        groupId,
        submittedAt,
        status: "sending",
        retry,
        fileName: file?.name,
        message: {
          id: key,
          pubkey,
          content,
          created_at: Math.floor(submittedAt),
          kind: kinds.ChatMessage,
          tags: replyTo ? [["q", replyTo.id, "", replyTo.pubkey]] : [],
        },
      },
    ]);
    void run();
  }
}

const OUTBOXES = new WeakMap<MessageSender, MessageOutbox>();

/** Get the account's outbox, preserving pending sends across route navigation. */
export function getMessageOutbox(sender: MessageSender): MessageOutbox {
  let outbox = OUTBOXES.get(sender);
  if (!outbox) {
    outbox = new MessageOutbox(sender);
    OUTBOXES.set(sender, outbox);
  }
  return outbox;
}
