import { IconMessages } from "@tabler/icons-react";

export function GroupsIndexPage() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
      <IconMessages className="size-10" />
      <p className="text-sm">No conversation selected</p>
    </div>
  );
}
