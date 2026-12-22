import { describe, expect, it } from "vitest";
import { insideWorktree, lockReason, madeByAgentChat, worktreeAt, worktreeName, type Worktree } from "../page/worktrees";

const at = (path: string, reason: string | null = null): Worktree => ({ name: "w", path, branch: "b", valid: true, locked: !!reason, lockReason: reason, changedFiles: 0, untrackedFiles: 0 });

describe("worktrees", () => {
  it("are named after the first message, as Core takes names", () => {
    expect(worktreeName("Fix the  Login!\nplease", "k3f9")).toBe("fix-the-login-k3f9");
    expect(worktreeName("한국어 요청", "k3f9")).toBe("chat-k3f9");
    for (const text of ["", "x".repeat(200), "Ünïcode ünd so weiter und so fort", "../../etc"]) expect(worktreeName(text)).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
  });
  it("keep the folder inside the repository the chat had", () => {
    expect(insideWorktree("/h/w", "/work/repo", "/work/repo/apps/web")).toBe("/h/w/apps/web");
    expect(insideWorktree("/h/w", "/work/repo", "/work/repo")).toBe("/h/w");
    expect(insideWorktree("/h/w", "", null)).toBe("/h/w");
    expect(insideWorktree("C:\\h\\w", "C:\\work\\repo", "C:\\work\\repo\\apps")).toBe("C:\\h\\w\\apps");
  });
  it("are found by a chat's folder, not by a name that only begins alike", () => {
    const list = [at("/h/fix"), at("/h/fix-2", lockReason("Fix\nit"))];
    expect(worktreeAt(list, "/h/fix-2/apps")).toBe(list[1]);
    expect(worktreeAt(list, "/h/other")).toBeNull();
    expect([madeByAgentChat(list[0]), madeByAgentChat(list[1]), list[1].lockReason]).toEqual([false, true, "RightPlace Agent Chat: Fix it"]);
  });
});
