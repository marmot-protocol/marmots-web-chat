import { StaleMediaPreparationError } from "@internet-privacy/marmot-ts";
import { describe, expect, it, vi } from "vitest";
import type { Rumor } from "applesauce-common/helpers/gift-wrap";

import { MediaStoredUnpublishedError } from "@/lib/marmot/actions/messages";
import { getMessageOutbox, MessageOutbox } from "@/lib/marmot/message-outbox";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const rumor = (content: string): Rumor => ({
  id: content.padEnd(64, "0"),
  pubkey: "a".repeat(64),
  content,
  kind: 9,
  tags: [],
  created_at: 1,
});

describe("MessageOutbox", () => {
  it("tracks simultaneous messages independently when acknowledgments arrive out of order", async () => {
    const first = deferred(),
      second = deferred();
    const sender = {
      sendText: vi.fn(async (_group, text, _reply, prepared) => {
        prepared(rumor(text));
        await (text === "first" ? first : second).promise;
      }),
      sendMedia: vi.fn(),
      sendPreparedMessage: vi.fn(),
    };
    const outbox = new MessageOutbox(sender);
    outbox.send("group", "pubkey", "first");
    outbox.send("group", "pubkey", "second");
    expect(sender.sendText).toHaveBeenCalledTimes(2);
    expect(outbox.messages$.value.map((entry) => entry.status)).toEqual([
      "sending",
      "sending",
    ]);
    second.resolve();
    await vi.waitFor(() =>
      expect(outbox.messages$.value[1].status).toBe("sent"),
    );
    expect(outbox.messages$.value[0].status).toBe("sending");
    first.reject(new Error("Relay rejected"));
    await vi.waitFor(() =>
      expect(outbox.messages$.value[0].status).toBe("failed"),
    );
    expect(outbox.messages$.value[0].error).toBe("Relay rejected");
  });

  it("retries a text message with its prepared rumor instead of building a new one", async () => {
    const retry = deferred();
    const textRumor = rumor("hello");
    const sender = {
      sendText: vi.fn(async (_group, _text, _reply, prepared) => {
        prepared(textRumor);
        throw new Error("Group was removed");
      }),
      sendMedia: vi.fn(),
      sendPreparedMessage: vi.fn(() => retry.promise),
    };
    const outbox = getMessageOutbox(sender);
    expect(getMessageOutbox(sender)).toBe(outbox);
    outbox.send("group", "pubkey", "hello");
    await vi.waitFor(() =>
      expect(outbox.messages$.value[0].status).toBe("failed"),
    );
    const entry = outbox.messages$.value[0];
    entry.retry();
    entry.retry();
    expect(sender.sendPreparedMessage).toHaveBeenCalledExactlyOnceWith(
      "group",
      textRumor,
    );
    retry.resolve();
    await vi.waitFor(() =>
      expect(outbox.messages$.value[0].status).toBe("sent"),
    );
    expect(sender.sendText).toHaveBeenCalledTimes(1);
    expect(outbox.messages$.value[0].message.id).toBe(textRumor.id);
  });

  it("retries a failed media send from the retained file, then drops the placeholder", async () => {
    const sender = {
      sendText: vi.fn(),
      sendMedia: vi
        .fn()
        .mockRejectedValueOnce(new StaleMediaPreparationError())
        .mockResolvedValueOnce("b".repeat(64)),
      sendPreparedMessage: vi.fn(),
    };
    const outbox = new MessageOutbox(sender);
    const file = new File(["image"], "photo.png");
    outbox.send("group", "pubkey", "caption", undefined, file);
    expect(outbox.messages$.value[0].fileName).toBe("photo.png");
    await vi.waitFor(() =>
      expect(outbox.messages$.value[0].status).toBe("failed"),
    );
    expect(outbox.messages$.value[0].error).toBe(
      new StaleMediaPreparationError().message,
    );
    outbox.messages$.value[0].retry();
    await vi.waitFor(() => expect(outbox.messages$.value).toHaveLength(0));
    expect(sender.sendMedia).toHaveBeenCalledTimes(2);
    expect(sender.sendMedia).toHaveBeenLastCalledWith(
      "group",
      file,
      "caption",
      undefined,
    );
    expect(sender.sendPreparedMessage).not.toHaveBeenCalled();
  });

  it("drops a media placeholder without offering a retry when the message was stored but not published", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sender = {
      sendText: vi.fn(),
      sendMedia: vi
        .fn()
        .mockRejectedValue(
          new MediaStoredUnpublishedError("c".repeat(64), new Error("no acks")),
        ),
      sendPreparedMessage: vi.fn(),
    };
    const outbox = new MessageOutbox(sender);
    outbox.send("group", "pubkey", "", undefined, new File(["x"], "a.bin"));
    await vi.waitFor(() => expect(outbox.messages$.value).toHaveLength(0));
    expect(sender.sendMedia).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
