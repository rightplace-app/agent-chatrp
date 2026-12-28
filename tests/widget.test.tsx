// @vitest-environment jsdom
// The widget with the shared dropdown of a new RightPlace, here a plain stand-in for it.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { widgetCtx, CHATS } from "./widgetFixture.js";

vi.mock("@rightplace/ui", async (original) => ({
  ...(await original<object>()),
  ResourceSelect: ({ resources, value, onValueChange, onOpenChange }: { resources: { id: string; name: string; projectName: string | null; pinned?: boolean }[]; value: string; onValueChange(id: string): void; onOpenChange(open: boolean): void }) => (
    <div>
      <button type="button" onClick={() => onOpenChange(true)}>{`Chosen: ${resources.find((r) => r.id === value)?.name}`}</button>
      {resources.map((r) => <button key={r.id} type="button" onClick={() => onValueChange(r.id)}>{`${r.pinned ? "own" : r.projectName}/${r.name}`}</button>)}
    </div>
  ),
}));

const { ChatWidget, shownChat, readChats } = await import("../page/widget/ChatWidget.js");
const { boundCtx } = await import("../page/widget/boundCtx.js");

afterEach(cleanup);

test("RightPlace's own chat comes first, and is shown until the person chooses another", async () => {
  const { ctx } = widgetCtx();
  const chats = await readChats(ctx);
  expect(chats.map(({ id, projectName, pinned }) => [id, projectName, pinned])).toEqual([["own", "My Defaults", true], ["c1", "Bakery", undefined], ["c2", "Bakery", undefined]]);
  expect(shownChat(chats, null)?.id).toBe("own");
  expect(shownChat(chats, "c2")?.id).toBe("c2");
  expect(shownChat(chats, "gone")?.id).toBe("own");
  // Before RightPlace keeps one itself: the first one the person made (the list has the newest first).
  expect(shownChat(chats.slice(1), null)?.id).toBe("c2");
  expect(shownChat(chats.slice(1), "c1")?.id).toBe("c1");
  expect(shownChat([], null)).toBeUndefined();
});

test("the chosen chat is the page of its Resource, and the one before stays as it was", async () => {
  const { ctx, asked, state, updateTab, openExternal } = widgetCtx();
  const { container } = render(<ChatWidget ctx={ctx} />);
  await screen.findByRole("button", { name: "Chosen: RightPlace Chat" });
  await screen.findByTitle("Folder the provider runs in: RightPlace Chat folder");
  // It takes no keyboard from the page beside it.
  expect(container.contains(document.activeElement)).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Bakery/Menu" }));
  await screen.findByRole("button", { name: "Chosen: Menu" });
  await waitFor(() => expect(asked.filter((a) => a.verb === "listChats").map((a) => a.resourceId)).toEqual(["own", "c2"]));
  const panes = [...container.querySelectorAll(".comp-agent-chat-widget__chat")];
  expect(panes.map((pane) => pane.hasAttribute("inert"))).toEqual([true, false]);
  expect([...state.values()].some((value) => value.includes("c2"))).toBe(true);
  // The tab beside it keeps its own title.
  expect(updateTab).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Open in a tab" }));
  expect(openExternal).toHaveBeenCalledWith("https://rightplace.app/open#/resource/c2");
});

test("a chosen chat that is gone gives its place to RightPlace's own", async () => {
  const { ctx, list } = widgetCtx();
  const { container } = render(<ChatWidget ctx={ctx} />);
  fireEvent.click(await screen.findByRole("button", { name: "Bakery/Menu" }));
  const open = await screen.findByRole("button", { name: "Chosen: Menu" });
  list.now = CHATS.filter((chat) => chat.id !== "c2");
  await act(async () => { fireEvent.click(open); });
  await screen.findByRole("button", { name: "Chosen: RightPlace Chat" });
  expect(container.querySelectorAll(".comp-agent-chat-widget__chat")).toHaveLength(1);
});

test("without one of RightPlace's own a chat is open all the same, and gives way when RightPlace's own arrives", async () => {
  const { ctx, asked, list, state } = widgetCtx({ chats: CHATS.slice(0, 2) });
  render(<ChatWidget ctx={ctx} />);
  const open = await screen.findByRole("button", { name: "Chosen: Menu" });
  await waitFor(() => expect(asked.filter((a) => a.verb === "listChats").map((a) => a.resourceId)).toEqual(["c2"]));
  // Not a choice of the person's: nothing is remembered.
  expect(state.size).toBe(0);
  list.now = CHATS;
  await act(async () => { fireEvent.click(open); });
  await screen.findByRole("button", { name: "Chosen: RightPlace Chat" });
});

test("without any chat it says how to get one", async () => {
  render(<ChatWidget ctx={widgetCtx({ chats: [] }).ctx} />);
  expect(await screen.findByText(/No Agent Chat yet/)).toBeTruthy();
});

test("the bound page keeps its view state apart, and takes drops only while it is shown", async () => {
  const kept = new Map<string, unknown>();
  const { ctx } = widgetCtx({ kept });
  let drop: (d: string) => void = () => {};
  const shown = { now: true };
  (ctx as { sdk: Record<string, unknown> }).sdk.drops = { on: (heard: (d: string) => void) => { drop = heard; return () => {}; } };
  const bound = boundCtx(ctx, "c1", "p1", () => shown.now);
  expect([bound.resourceId, bound.projectId]).toEqual(["c1", "p1"]);
  await bound.sdk.viewState!.set("lastChatId", "x");
  expect([...kept]).toEqual([["widget:c1:lastChatId", "x"]]);
  expect(bound.sdk.workspaces?.updateTab).toBeUndefined();
  const heard = vi.fn();
  bound.sdk.drops!.on(heard as never);
  drop("one"); shown.now = false; drop("two");
  expect(heard.mock.calls).toEqual([["one"]]);
});
