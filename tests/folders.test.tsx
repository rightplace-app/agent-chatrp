// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { chatFolder, folderTrust, isOutside, joinFolder, parentFolders, projectRootFrom, startError, within } from "../page/folders.js";
import { FolderPicker } from "../page/FolderPicker.js";

afterEach(() => cleanup());

test("a picked folder inside the project becomes relative; others stay absolute", () => {
  expect(chatFolder("/p/site/apps/web", "/p/site")).toBe("apps/web");
  expect(chatFolder("/p/site/", "/p/site")).toBe("");
  expect(chatFolder("/p/site-2", "/p/site")).toBe("/p/site-2");
  expect(chatFolder("C:\\p\\site\\web", "C:\\p\\site")).toBe("web");
  expect(chatFolder("/x", null)).toBe("/x");
  expect([isOutside("/x"), isOutside("C:\\x"), isOutside("apps/web"), isOutside(""), isOutside(null)]).toEqual([true, true, false, false, false]);
});

test("the project folder is not learned from a chat outside it", () => {
  expect(projectRootFrom("/p/site/apps/web", "apps/web")).toBe("/p/site");
  expect(projectRootFrom("/p/site", "")).toBe("/p/site");
  expect(projectRootFrom("/other", "/other")).toBeNull();
});

test("folder paths: parts, parents and what is inside", () => {
  expect([joinFolder("", "a"), joinFolder("a", "b"), joinFolder("/x", "b"), joinFolder("/", "b"), joinFolder("C:\\x", "b")]).toEqual(["a", "a/b", "/x/b", "/b", "C:\\x\\b"]);
  expect(parentFolders("apps/web/page", "")).toEqual(["", "apps", "apps/web"]);
  expect(parentFolders("/w/other/a/b", "/w/other")).toEqual(["/w/other", "/w/other/a"]);
  expect(parentFolders("C:\\w\\a", "C:\\w")).toEqual(["C:\\w"]);
  expect([parentFolders("", ""), parentFolders("/w", "/w")]).toEqual([[], []]);
  expect([within("/w/other/a", "/w/other"), within("/w/other", "/w/other/"), within("/w/other-2", "/w/other")]).toEqual([true, true, false]);
});

const memory = () => {
  const saved = new Map<string, unknown>();
  return { get: async <T,>(key: string) => (saved.get(key) as T) ?? null, set: async (key: string, value: unknown) => { saved.set(key, value); } };
};

test("a trusted folder stays trusted, with the folders inside it only", async () => {
  const store = memory();
  await folderTrust(store).add("/w/other/a");
  await folderTrust(store).add("/w/other");
  const later = folderTrust(store);
  expect([await later.has("/w/other/a/b"), await later.has("/w"), await later.has("/w/other-2")]).toEqual([true, false, false]);
  expect(await store.get("agent-chat.trustedFolders")).toEqual(["/w/other"]);
});

const tree: Record<string, string[]> = { "": ["apps", "docs"], apps: ["web"], "/work/other": ["src"], "/work/other/src": [] };
const picker = ({ pickOutside, value = "", store = memory(), listFolders = async (path: string) => tree[path] ?? [] }: {
  pickOutside?: () => Promise<string | null>; value?: string; store?: ReturnType<typeof memory>; listFolders?: (path: string) => Promise<string[]>;
} = {}) => {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(<FolderPicker open onClose={onClose} value={value} onPick={onPick} listFolders={listFolders} rootName="site" pickOutside={pickOutside} trust={folderTrust(store)} />);
  return { onPick, onClose, store };
};
const row = (name: string) => screen.findByRole("treeitem", { name: new RegExp(name) });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("a folder outside is asked about once, then shown open above the closed project folder", async () => {
  const { onPick, store } = picker({ pickOutside: async () => "/work/other" });
  await row("apps");
  click("Open folder");
  expect(await screen.findByText("Trust this folder?")).toBeTruthy();
  click("Trust folder");
  const top = await row("Outside the project");
  expect([top.getAttribute("aria-expanded"), top.getAttribute("aria-selected"), top.title]).toEqual(["true", "true", "/work/other"]);
  expect((await row("^Close site|^Open site|site")).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(await row("src"));
  expect(onPick).not.toHaveBeenCalled();
  click("Use this folder");
  await waitFor(() => expect(onPick).toHaveBeenCalledWith("/work/other/src"));
  expect(await folderTrust(store).has("/work/other")).toBe(true);
});

test("a folder that is not trusted, or a cancelled dialog, changes nothing", async () => {
  const pick = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValue("/work/other");
  const { onPick, store } = picker({ pickOutside: pick });
  await row("apps");
  click("Open folder");
  await waitFor(() => expect((screen.getByRole("button", { name: "Open folder" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByText("Trust this folder?")).toBeNull();
  click("Open folder");
  await screen.findByText("Trust this folder?");
  const cancels = screen.getAllByRole("button", { name: "Cancel" });
  fireEvent.click(cancels[cancels.length - 1]!);
  await waitFor(() => expect(screen.queryByText("Trust this folder?")).toBeNull());
  expect(screen.queryByText("Outside the project")).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
  expect(await folderTrust(store).has("/work/other")).toBe(false);
});

test("the two folders are gone between, one open at a time", async () => {
  const { onPick } = picker({ value: "/work/other/src" });
  expect((await row("Outside the project")).getAttribute("aria-expanded")).toBe("true");
  const project = await row("site");
  fireEvent.click(project);
  await row("apps");
  expect((await row("Outside the project")).getAttribute("aria-expanded")).toBe("false");
  click("Use this folder");
  await waitFor(() => expect(onPick).toHaveBeenCalledWith(""));
});

test("the chosen folder shows with its parents open; keys move, close and choose", async () => {
  const { onPick } = picker({ value: "apps/web" });
  expect((await row("web")).getAttribute("aria-selected")).toBe("true");
  const input = screen.getByPlaceholderText("Search folders");
  fireEvent.keyDown(input, { key: "ArrowLeft" });
  fireEvent.keyDown(input, { key: "ArrowLeft" });
  expect((await row("apps")).getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(onPick).toHaveBeenCalledWith("apps"));
});

test("a refused permission is said in plain words, and nothing is chosen", async () => {
  const { onPick } = picker({ pickOutside: async () => { throw new Error("ctx.sdk.dialog.openFile requires 'fs:local:read' scope"); } });
  click("Open folder");
  expect((await screen.findByRole("alert")).textContent).toContain("no permission for folders outside the project");
  expect(onPick).not.toHaveBeenCalled();
});

test("a Core that cannot list outside the project says so, and the folder can still be chosen", async () => {
  picker({ value: "/work/other", listFolders: async (path) => { if (isOutside(path)) throw new Error("unknown operation localFs.readDir"); return []; } });
  expect(await screen.findByText("Update RightPlace to see the folders in here.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Use this folder" }) as HTMLButtonElement).disabled).toBe(false);
});

test("a Core that cannot run outside the project says so in plain words", () => {
  const old = new Error("cwd must be a relative path inside its root");
  expect(String(startError(old, "/work/other"))).toContain("Update RightPlace");
  expect(startError(old, "apps/web")).toBe(old);
  expect(String(startError(new Error("a folder outside the project needs the fs:local:read scope, which is not granted"), "/x"))).toContain("no permission");
  const other = new Error("agent not found");
  expect(startError(other, "/x")).toBe(other);
});
