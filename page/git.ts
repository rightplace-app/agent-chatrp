/**
 * The one line of git facts Agent Chat shows about a chat's folder: its branch
 * and how much is changed. Everything else about the repository is the Git
 * Applet's, opened over the page at that repository.
 * Design: rightplace-project docs/proposals/2026-12-21-agent-chat-composer-queue-git-design.md, section 5.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

const GIT_APPLET = "@rightplace/git";

/** `repository`: its folder, or "" for the project's own folder. */
export interface GitState { repository: string; branch: string | null; detached: boolean; changed: number; ahead: number; behind: number }
/** Where to look: an absolute folder, else the project's own. */
export interface GitPlace { folder: string | null; projectId: string | null }

/** The repository of `place`, read when the place or `moment` changes and when the page is shown again. Null when there is none. */
export function useGitState(call: (verb: string, params: Record<string, unknown>) => Promise<unknown>, { folder, projectId }: GitPlace, moment: string): { state: GitState | null; refresh: () => void } {
  const [found, setFound] = useState<{ place: string; state: GitState | null } | null>(null);
  const place = folder ?? (projectId ? `project:${projectId}` : "");
  const latest = useRef(place);
  latest.current = place;
  const refresh = useCallback(() => {
    if (!place) return;
    void call("gitState", folder ? { folder } : { projectId }).then((result) => {
      if (latest.current !== place) return;
      const state = result as Partial<GitState> | null;
      setFound({ place, state: typeof state?.repository === "string" ? (state as GitState) : null });
    }).catch(() => {
      // Not a chat matter: a folder that cannot be read shows no branch.
      if (latest.current === place) setFound({ place, state: null });
    });
  }, [call, place, folder, projectId]);
  useEffect(refresh, [refresh, moment]);
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [refresh]);
  return { state: found?.place === place ? found.state : null, refresh };
}

/** Opens the Git page over this one, at the repository `root` ("": the project's own); resolves when it is closed. */
export async function openGit(ctx: AppletCtx, root: string, projectId: string | null): Promise<void> {
  const open = ctx.sdk.ui?.openAppletModal;
  if (!open) throw new Error("This version of RightPlace cannot open Git from here.");
  const name = root.split(/[\\/]/).filter(Boolean).pop() ?? "Git";
  await open({
    appletId: GIT_APPLET, title: name, tabPath: root ? `repository?folder=${encodeURIComponent(root)}` : "repository",
    ...(projectId && !root ? { projectId } : {}),
  });
}

export function gitText({ branch, detached, changed }: GitState): string {
  return `${detached ? "No branch" : branch ?? "No commits yet"}${changed ? ` · ${changed} changed` : ""}`;
}
