// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Composer } from "../page/Composer";
import { Thread } from "../page/Thread";

afterEach(cleanup);
const agent = { id: "a", name: "A", icon: "a" };
const PNG = "data:image/png;base64,aGk=";

it("an attached image opens large and closes again, and stays attached", async () => {
  render(<Composer agents={[agent]} agentId="a" onPickProvider={() => {}} state={undefined} text="" onText={() => {}} onSend={vi.fn()} />);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [new File(["hi"], "shot.png", { type: "image/png" })] } });
  fireEvent.click(await screen.findByRole("button", { name: "Enlarge shot.png" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.querySelector("img")?.getAttribute("src")).toBe(PNG);
  fireEvent.click(screen.getByRole("button", { name: "Close image" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeTruthy();
});

it("a sent image opens the same way, and a click on it closes it", async () => {
  render(<Thread agent={agent} live={false} followKey="" openLink={() => {}}
    items={[{ id: "u", kind: "user", text: "look", attachments: [{ id: "f", name: "shot.png", mimeType: "image/png", size: 2, kind: "image", dataUrl: PNG }] }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Enlarge shot.png" }));
  fireEvent.click((await screen.findByRole("dialog")).querySelector("img")!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
