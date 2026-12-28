// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Onboarding } from "../page/Onboarding.js";
import { ProviderReel } from "../page/ProviderReel.js";

const width = { now: 300 };
let frames: { offset: number; transform: string }[][] = [];
const TWO = [{ icon: "claude-code", name: "Claude Code" }, { icon: "codex", name: "Codex" }];

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width.now);
  // jsdom has no animations: each one is written down and is over after its time.
  HTMLElement.prototype.animate = function (this: HTMLElement, keys: unknown, options: { duration: number }) {
    if (this.className.includes("__strip")) frames.push(keys as never);
    return { finished: new Promise<void>((done) => setTimeout(done, options.duration)), cancel: () => {} } as never;
  } as never;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); delete (HTMLElement.prototype as { animate?: unknown }).animate; });

test("a widget shows one mark at a time, a wide page the row of badges, never both", () => {
  width.now = 450;
  const { container, unmount } = render(<Onboarding onSetUp={() => {}} hint={false} />);
  expect(container.querySelector(".comp-agent-chat-reel")).not.toBeNull();
  expect(container.querySelector(".comp-agent-chat-onboarding__badge")).toBeNull();
  expect(screen.getByRole("button", { name: "Set up providers" })).toBeTruthy();
  unmount();
  width.now = 760;
  const wide = render(<Onboarding onSetUp={() => {}} hint={false} />).container;
  expect(wide.querySelector(".comp-agent-chat-reel")).toBeNull();
  expect(wide.querySelectorAll(".comp-agent-chat-onboarding__badge")).toHaveLength(8);
});

test("the marks move one place at a time, and the edge lights up when the next one is there", async () => {
  const { container } = render(<ProviderReel providers={TWO} />);
  const reel = container.querySelector(".comp-agent-chat-reel")!;
  const name = () => container.querySelector(".comp-agent-chat-reel__name")!.textContent;
  const lit = () => reel.className.includes("--lit");
  expect([name(), lit()]).toEqual(["Claude Code", true]);
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(lit()).toBe(false);
  // Two marks, three rounds: the first stands at place 2, the next at 3.
  expect([frames[0]![0]!.transform, frames[0]!.at(-1)!.transform]).toEqual(["translateX(-144px)", "translateX(-219px)"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(720); });
  expect([name(), lit()]).toEqual(["Codex", true]);
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  expect(name()).toBe("Claude Code");
});

test("with reduced motion one mark stands still", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") }));
  const { container } = render(<ProviderReel providers={TWO} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  expect(frames).toHaveLength(0);
  expect(container.querySelector(".comp-agent-chat-reel--lit")).not.toBeNull();
  vi.unstubAllGlobals();
});
