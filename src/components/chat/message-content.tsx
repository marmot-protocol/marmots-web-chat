import { memo, useMemo } from "react";
import { getParsedContent, nostrMentions } from "applesauce-content/text";

import { useMarmotAccount } from "@/hooks/use-marmot";
import { useProfile } from "@/hooks/use-profile";
import { mentionLabel } from "@/lib/profile-search";
import { cn } from "@/lib/utils";

/**
 * Only NIP-19 links are parsed: the chat otherwise shows text exactly as
 * written. The list is module-level so Applesauce keys its work by it.
 */
const MENTION_TRANSFORMERS = [nostrMentions];

/**
 * `@name` for a `nostr:npub…` / `nostr:nprofile…` mention: display name, else
 * name, else a short npub. Highlighted when it names the signed-in account.
 */
function Mention({ pubkey, me }: { pubkey: string; me: boolean }) {
  const profile = useProfile(pubkey);
  return (
    // Inherits the bubble's colour, so it reads on both sides of the chat.
    <span className={cn("font-semibold", me && "bg-current/15 px-0.5")}>
      @{mentionLabel(profile, pubkey)}
    </span>
  );
}

/**
 * A message's text with NIP-27 people mentions shown as `@name`. Links to
 * notes and other events stay as written. Parses the content string, never
 * the rumor, so nothing is cached on stored messages.
 */
export const MessageContent = memo(function MessageContent({
  content,
}: {
  content: string;
}) {
  const me = useMarmotAccount()?.pubkey;
  const nodes = useMemo(
    () =>
      // Skip the parser for the common plain-text message.
      /(?:npub|nprofile|note|nevent|naddr)1/i.test(content)
        ? getParsedContent(content, undefined, MENTION_TRANSFORMERS, null)
            .children
        : null,
    [content],
  );
  if (!nodes) return <>{content}</>;

  return (
    <>
      {nodes.map((node, i) => {
        if (node.type === "text") return node.value;
        if (node.type === "mention") {
          const { decoded } = node;
          const pubkey =
            decoded.type === "npub"
              ? decoded.data
              : decoded.type === "nprofile"
                ? decoded.data.pubkey
                : undefined;
          if (pubkey)
            return <Mention key={i} pubkey={pubkey} me={pubkey === me} />;
          return `nostr:${node.encoded}`;
        }
        return null;
      })}
    </>
  );
});
