// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { chatFolder, isOutside, projectRootFrom, startError } from "../page/folders.js";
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

const picker = (pickOutside?: () => Promise<string | null>, value = "") => {
  const onPick = vi.fn();
  const listFolders = vi.fn(async () => ["apps"]);
  render(<FolderPicker open onClose={() => {}} value={value} onPick={onPick} listFolders={listFolders} rootName="site" pickOutside={pickOutside} />);
  return { onPick, listFolders };
};

test("the folder button chooses a folder outside the project; cancel keeps the choice", async () => {
  const pick = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce("/work/other");
  const { onPick } = picker(pick);
  const button = () => screen.getByLabelText("Choose a folder outside the project") as HTMLButtonElement;
  fireEvent.click(button());
  await waitFor(() => expect(button().disabled).toBe(false));
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.click(button());
  await waitFor(() => expect(onPick).toHaveBeenCalledWith("/work/other"));
});

test("a refused permission is said in plain words, and nothing is chosen", async () => {
  const { onPick } = picker(async () => { throw new Error("ctx.sdk.dialog.openFile requires 'fs:local:read' scope"); });
  fireEvent.click(screen.getByLabelText("Choose a folder outside the project"));
  expect((await screen.findByRole("alert")).textContent).toContain("no permission for folders outside the project");
  expect(onPick).not.toHaveBeenCalled();
});

test("with a folder outside chosen, the list still starts at the project folder", async () => {
  const { listFolders } = picker(async () => null, "/work/other");
  await waitFor(() => expect(listFolders).toHaveBeenCalledWith(""));
  expect(screen.getByText("/work/other")).toBeTruthy();
});

test("a Core that cannot run outside the project says so in plain words", () => {
  const old = new Error("cwd must be a relative path inside its root");
  expect(String(startError(old, "/work/other"))).toContain("Update RightPlace");
  expect(startError(old, "apps/web")).toBe(old);
  expect(String(startError(new Error("a folder outside the project needs the fs:local:read scope, which is not granted"), "/x"))).toContain("no permission");
  const other = new Error("agent not found");
  expect(startError(other, "/x")).toBe(other);
});
