import { Check, ChevronDown, GitBranch, GitFork } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@rightplace/ui";
import { gitText, type GitState } from "./git.js";
import type { Worktree } from "./worktrees.js";

export interface PlaceMenuProps {
  git: GitState;
  worktrees: Worktree[];
  /** The chat gets a worktree of its own when its first message is sent. */
  fresh: boolean;
  /** The worktree chosen for the chat, by its folder. */
  chosen: string | null;
  onThisFolder: () => void;
  onFresh: () => void;
  onWorktree: (worktree: Worktree) => void;
}

/** Where a new chat works: this folder, a new worktree, or one that exists. */
export function PlaceMenu({ git, worktrees, fresh, chosen, onThisFolder, onFresh, onWorktree }: PlaceMenuProps) {
  const branch = git.branch ?? "HEAD";
  const usable = worktrees.filter((w) => w.valid);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="comp-agent-chat-place flex h-6 max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1 hover:bg-foreground/5 data-[state=open]:bg-foreground/5" title="Where this chat works">
          {fresh ? <GitFork size={14} className="shrink-0" /> : <GitBranch size={14} className="shrink-0" />}
          <span className="truncate">{fresh ? `New worktree from ${branch}` : gitText(git)}</span>
          <ChevronDown size={13} className="shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="comp-agent-chat-place__menu max-w-sm min-w-64">
        <DropdownMenuItem className="comp-agent-chat-place__here" onSelect={onThisFolder}>
          <GitBranch /><span className="min-w-0 truncate">This folder</span>{!fresh && !chosen && <Check className="ml-auto" />}
        </DropdownMenuItem>
        <DropdownMenuItem className="comp-agent-chat-place__fresh" onSelect={onFresh}>
          <GitFork />
          <span className="min-w-0">
            <span className="block">New worktree</span>
            <span className="block opacity-70">{`Its own folder and branch, from ${branch} as committed.${git.changed && !chosen ? " Uncommitted changes stay here." : ""}`}</span>
          </span>
          {fresh && <Check className="ml-auto" />}
        </DropdownMenuItem>
        {usable.length > 0 && <DropdownMenuSeparator />}
        {usable.map((w) => (
          <DropdownMenuItem key={w.name} className="comp-agent-chat-place__worktree" onSelect={() => onWorktree(w)}
            data-rp-id={w.name} data-rp-type="git.worktree" data-rp-label={w.name}>
            <GitFork />
            <span className="min-w-0">
              <span className="block truncate">{w.name}</span>
              <span className="block truncate opacity-70">{[w.branch ?? "No branch", w.changedFiles + w.untrackedFiles ? `${w.changedFiles + w.untrackedFiles} changed` : null, w.lockReason].filter(Boolean).join(" · ")}</span>
            </span>
            {chosen === w.path && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
