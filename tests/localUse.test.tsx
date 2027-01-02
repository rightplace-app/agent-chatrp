// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Composer } from "../page/Composer.js";
import { cpuText, inPickerOrder, LocalModels, localModel, memoryText, runsHere, takes, type ListLocalModels, type LocalModel } from "../page/localUse.js";
import { emptyTranscript } from "../page/acp/transcript.js";
import type { SessionState } from "../page/acp/session.js";

const REPO = "acme/small-4.0-GGUF";
const model = (more: Partial<LocalModel> = {}): LocalModel => ({ id: REPO, on: true, memoryBytes: 1.9 * 1024 ** 3, cpuPercent: 12.4, ...more });

test("Local Models stands last among the providers, the others keep their order", () => {
  const ids = (list: string[]) => inPickerOrder(list.map((id) => ({ id }))).map((a) => a.id);
  expect(ids(["local-models", "codex", "claude-code"])).toEqual(["codex", "claude-code", "local-models"]);
  expect(ids(["codex"])).toEqual(["codex"]);
  expect(ids(["local-models"])).toEqual(["local-models"]);
});

test("only a model RightPlace runs on this computer counts as local", () => {
  expect(runsHere("local-models", REPO)).toBe(true);
  expect(runsHere("rightplace-agent", REPO)).toBe(false);
  expect(runsHere("rp-operation", undefined)).toBe(false);
  expect(runsHere("opencode", `rightplace-local/${REPO}`)).toBe(true);
  expect(runsHere("hermes", `custom:rightplace-local:${REPO}`)).toBe(true);
  // The same model from a cloud provider, and a provider without a model.
  expect(runsHere("opencode", `openrouter/${REPO}`)).toBe(false);
  expect(runsHere("claude-code", "opus")).toBe(false);
  expect(runsHere("local-models", undefined)).toBe(false);
});

test("the model is found by the name the provider gives it", () => {
  const models = [model({ id: "GGUF" }), model()];
  expect(localModel(models, REPO)?.id).toBe(REPO);
  expect(localModel(models, `rightplace-local/${REPO}`)?.id).toBe(REPO);
  expect(localModel(models, `custom:rightplace-local:${REPO}`)?.id).toBe(REPO);
  expect(localModel(models, "acme/other-GGUF")).toBeUndefined();
});

test("the numbers are told as they are known", () => {
  expect([0, 0.3, 12.4, 100].map(cpuText)).toEqual(["0% CPU", "<1% CPU", "12% CPU", "100% CPU"]);
  expect([519 * 1024 ** 2, 1.9 * 1024 ** 3, 16 * 1024 ** 3].map(memoryText)).toEqual(["519 MB", "1.9 GB", "16 GB"]);
  expect(takes(model(), true)).toBe("12% CPU · 1.9 GB");
  // The first reading, and a RightPlace that tells the memory only.
  expect(takes(model({ cpuPercent: null }), false)).toBe("1.9 GB");
  expect(takes(model({ cpuPercent: undefined }), false)).toBe("1.9 GB");
  expect(takes(model({ cpuPercent: null, memoryBytes: null }), false)).toBeNull();
  const off = model({ on: false, cpuPercent: null, memoryBytes: null });
  expect([takes(off, false), takes(off, true), takes(undefined, true)]).toEqual(["Not running", "Starting…", null]);
});

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); Reflect.deleteProperty(Element.prototype, "checkVisibility"); });

const state = (value: string, phase: string) => ({
  phase, changing: null, modes: [],
  transcript: { ...emptyTranscript(), configOptions: [{ id: "model", name: "Model", category: "model", currentValue: value, options: [{ value, name: "Small 4.0" }] }] },
}) as unknown as SessionState;
const chat = (list: ListLocalModels | undefined, provider: string, value: string, phase = "ready") => (
  <LocalModels.Provider value={list}>
    <Composer agents={[{ id: provider, name: "Provider", icon: provider }]} agentId={provider} state={state(value, phase)} text="" onText={() => {}} onSend={() => {}} />
  </LocalModels.Provider>
);
const shown = () => [...document.querySelectorAll(".comp-agent-chat-composer__local-use")].map((el) => el.textContent);
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

test("beside a local model its use shows, and follows it while it answers", async () => {
  let now = model();
  const list = vi.fn(async () => ({ models: [now] }));
  const { rerender } = render(chat(list, "local-models", REPO, "turn"));
  await wait(0);
  // Once beside the model and once below the box; the width of the chat shows one of them.
  expect(shown()).toEqual(["12% CPU · 1.9 GB", "12% CPU · 1.9 GB"]);
  now = model({ cpuPercent: 48 });
  await wait(2_000);
  expect(shown()[0]).toBe("48% CPU · 1.9 GB");
  // At rest it is read less often.
  rerender(chat(list, "local-models", REPO, "ready"));
  await wait(0);
  list.mockClear();
  await wait(4_900);
  expect(list).not.toHaveBeenCalled();
  await wait(200);
  expect(list).toHaveBeenCalledTimes(1);
});

test("a cloud model shows nothing and asks nothing", async () => {
  const list = vi.fn(async () => ({ models: [model()] }));
  const { rerender } = render(chat(list, "opencode", `openrouter/${REPO}`, "turn"));
  await wait(10_000);
  expect([shown(), list.mock.calls.length]).toEqual([[], 0]);
  rerender(chat(list, "opencode", `rightplace-local/${REPO}`, "turn"));
  await wait(0);
  expect(shown()[0]).toBe("12% CPU · 1.9 GB");
  rerender(chat(list, "opencode", `openrouter/${REPO}`, "turn"));
  expect(shown()).toEqual([]);
});

test("a hidden chat and a closed one ask nothing", async () => {
  let visible = false;
  Element.prototype.checkVisibility = () => visible;
  const list = vi.fn(async () => ({ models: [model()] }));
  const { unmount } = render(chat(list, "local-models", REPO, "turn"));
  await wait(10_000);
  expect(list).not.toHaveBeenCalled();
  visible = true;
  await wait(2_000);
  expect(list).toHaveBeenCalledTimes(1);
  unmount();
  await wait(10_000);
  expect(list).toHaveBeenCalledTimes(1);
});

test("a refusal shows nothing and is not repeated at once; without ctx.sdk.models there is nothing", async () => {
  const list = vi.fn(async (): Promise<{ models: LocalModel[] }> => { throw new Error("permission denied"); });
  render(chat(list, "local-models", REPO, "turn"));
  await wait(20_000);
  expect([shown(), list.mock.calls.length]).toEqual([[], 1]);
  cleanup();
  render(chat(undefined, "local-models", REPO, "turn"));
  await wait(5_000);
  expect(shown()).toEqual([]);
});
