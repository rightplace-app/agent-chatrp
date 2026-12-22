// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";
import AppearanceSettings from "../page/AppearanceSettings.js";
import { DEFAULT_APPEARANCE, parseAppearance } from "../page/appearance.js";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
afterEach(() => cleanup());

/** One device: the saved rows and the Applet's events, shared by its pages. */
function device(saved?: unknown, failSave = false) {
  const rows = new Map<string, string>(saved ? [["shared-setting:appearance", JSON.stringify(saved)]] : []);
  const heard = new Map<string, Set<(p: unknown) => void>>();
  const set = vi.fn(async ({ scopeKey, valueJson }: { scopeKey: string; valueJson: string }) => { if (failSave) throw new Error("no"); rows.set(scopeKey, valueJson); });
  const A = "@rightplace/agent-chat.";
  const page = (resourceId: string) => ({
    resourceId,
    methods: { [`${A}listAgents`]: async () => ({ agents: [] }), [`${A}listChats`]: async () => ({ chats: [] }) },
    sdk: {
      appletState: { get: async ({ scopeKey }: { scopeKey: string }) => rows.get(scopeKey) ?? null, set },
      events: {
        listen: async (name: string, cb: (p: unknown) => void) => { heard.set(name, (heard.get(name) ?? new Set()).add(cb)); return () => { heard.get(name)?.delete(cb); }; },
        emit: async (name: string, payload: unknown) => { heard.get(name)?.forEach((cb) => cb(payload)); },
      },
      viewState: { get: async () => null, set: async () => {}, delete: async () => {} }, workspaces: {},
    },
  }) as never;
  return { page, rows, set };
}
const content = () => document.querySelector<HTMLElement>(".comp-agent-chat-app__content")!;
const slider = () => screen.getByLabelText("Text size") as HTMLInputElement;

test("a broken or partial saved value is repaired", () => {
  expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  expect(parseAppearance({ textSize: 999, width: "toString", font: 'A"; color: red', codeFont: 3 })).toEqual({ textSize: 160, width: "medium", font: "A color: red", codeFont: "" });
});

test("a change in Settings reaches an open chat of another Resource, and is saved once", async () => {
  const { page, rows, set } = device();
  render(<><AgentChatApp ctx={page("r1")} /><AppearanceSettings ctx={page("r2")} /></>);
  expect(content().style.getPropertyValue("--rp-text-size")).toContain("* 1.2");
  await waitFor(() => expect(slider().disabled).toBe(false));
  for (const v of ["130", "140", "150"]) fireEvent.change(slider(), { target: { value: v } });
  expect(slider().value).toBe("150");
  await waitFor(() => expect(content().style.getPropertyValue("--rp-text-size")).toContain("* 1.5"));
  expect(set).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("tab", { name: "Full" }));
  await waitFor(() => expect(content().style.getPropertyValue("--agent-chat-width")).toBe("100%"));
  expect(JSON.parse(rows.get("shared-setting:appearance")!)).toEqual({ ...DEFAULT_APPEARANCE, textSize: 150, width: "full" });
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  await waitFor(() => expect(content().style.getPropertyValue("--agent-chat-width")).toBe("56rem"));
});

test("a change is saved when Settings closes at once", async () => {
  const { page, rows } = device();
  const view = render(<AppearanceSettings ctx={page("r1")} />);
  await waitFor(() => expect(slider().disabled).toBe(false));
  fireEvent.change(slider(), { target: { value: "100" } });
  view.unmount();
  await act(async () => {});
  expect(JSON.parse(rows.get("shared-setting:appearance")!).textSize).toBe(100);
});

test("a font this list does not know is shown by name; a failed save is said", async () => {
  const { page } = device({ ...DEFAULT_APPEARANCE, font: "My Font" }, true);
  render(<AppearanceSettings ctx={page("r1")} />);
  const name = await screen.findByLabelText("Font name") as HTMLInputElement;
  expect(name.value).toBe("My Font");
  fireEvent.change(name, { target: { value: "My Font 2" } });
  expect(await screen.findByText("The change could not be saved.")).toBeTruthy();
});
