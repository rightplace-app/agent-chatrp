// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ModelPicker } from "../page/ModelPicker.js";

afterEach(cleanup);
const show = (opened: boolean) => {
  const onSetUp = vi.fn(async () => opened), onSettingsOpen = vi.fn(), onClose = vi.fn();
  render(<ModelPicker open onClose={onClose} agents={[]} agentId={null} selects={[]} onPick={() => {}} onSetUp={onSetUp} onSettingsOpen={onSettingsOpen} />);
  fireEvent.click(screen.getByRole("button", { name: "Set up providers" }));
  return { onSetUp, onSettingsOpen, onClose };
};

test("the picker's button opens Settings > Providers and the picker goes away", async () => {
  const { onSetUp, onSettingsOpen, onClose } = show(true);
  await vi.waitFor(() => expect(onSettingsOpen).toHaveBeenCalledOnce());
  expect(onSetUp).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled(); // it would put the focus back into the chat, under Settings
});

test("where Settings cannot be opened, the picker says the way", async () => {
  const { onSettingsOpen } = show(false);
  expect(await screen.findByText("Open Settings, then choose Providers.")).toBeTruthy();
  expect(onSettingsOpen).not.toHaveBeenCalled();
});
