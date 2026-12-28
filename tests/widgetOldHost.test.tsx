// @vitest-environment jsdom
// A RightPlace without the shared dropdown: the page loads and a plain menu chooses.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { widgetCtx, CHATS } from "./widgetFixture.js";

vi.mock("@rightplace/ui", async (original) => ({ ...(await original<object>()), ResourceSelect: undefined, ResourceList: undefined }));
const { ChatWidget } = await import("../page/widget/ChatWidget.js");

afterEach(cleanup);

test("an older RightPlace gets a plain menu, and a plain list before a chat is chosen", async () => {
  const first = render(<ChatWidget ctx={widgetCtx().ctx} />);
  expect(await screen.findByRole("button", { name: "RightPlace Chat" })).toBeTruthy();
  first.unmount();
  render(<ChatWidget ctx={widgetCtx({ chats: CHATS.slice(0, 2) }).ctx} />);
  expect((await screen.findAllByRole("listitem")).map((row) => row.textContent)).toEqual(["Agent Chat (Bakery)", "Menu (Bakery)"]);
});
