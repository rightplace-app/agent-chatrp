// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { AgentSession, type SessionHost, type SessionState } from "../page/acp/session.js";
import { Composer } from "../page/Composer.js";

afterEach(() => cleanup());

const model = (currentValue: string) => [{ id: "model", name: "Model", category: "model", currentValue, options: [{ value: "a", name: "Old model" }, { value: "b", name: "New model" }] }];

/** A session whose provider answers a model change only when told to. */
async function open() {
  const entries: { seq: number; at: number; dir: "in" | "out" | "start"; text: string }[] = [];
  let heard: (payload: unknown) => void = () => {};
  const add = (dir: "in" | "out" | "start", text: string) => { entries.push({ seq: entries.length + 1, at: 0, dir, text }); };
  const out = (line: object) => { add("out", JSON.stringify(line)); heard({ key: "k", stream: "stdout", chunk: "x" }); };
  let answer: (reply: object) => void = () => {};
  const host = {
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === "startAgent") { add("start", "{}"); return { cwd: "/p", alreadyRunning: false }; }
      if (method === "readChat") return { entries: entries.filter((e) => e.seq > Number(params.after ?? 0)), more: false };
      if (method === "sendToAgent") {
        add("in", String(params.text).trimEnd());
        const m = JSON.parse(String(params.text)) as { id: number; method: string };
        const reply = (body: object) => out({ jsonrpc: "2.0", id: m.id, ...body });
        if (m.method === "initialize") queueMicrotask(() => reply({ result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }));
        if (m.method === "session/new") queueMicrotask(() => reply({ result: { sessionId: "s", configOptions: model("a") } }));
        if (m.method === "session/set_config_option") answer = reply;
      }
      return {};
    },
    emit: async () => {},
    listen: async (event: string, handler: (payload: unknown) => void) => { if (event.endsWith(".output")) heard = handler; return () => {}; },
  } as unknown as SessionHost;
  const seen = { state: null as unknown as SessionState };
  const session = new AgentSession(host, "k", { id: "opencode", name: "OpenCode", icon: "opencode" }, (s) => { seen.state = s; }, () => {});
  await session.start(null);
  return { session, seen, answer: (reply: object) => answer(reply) };
}

const chip = (state: SessionState, session?: AgentSession) => {
  cleanup();
  render(<Composer agents={[{ id: "opencode", name: "OpenCode", icon: "opencode" }]} agentId="opencode" state={state} session={session} text="" onText={() => {}} onSend={() => {}} />);
  return screen.getByRole("button", { name: "Provider and model" });
};
const loading = () => screen.queryByRole("status", { name: "Loading the model" });

test("while a new model is being set the chip loads, then shows its name", async () => {
  const { session, seen, answer } = await open();
  expect(chip(seen.state, session).textContent).toContain("Old model");
  expect(loading()).toBeNull();
  const change = session.setOption("model", "b");
  await waitFor(() => expect(seen.state.changing).toBe("model"));
  expect(chip(seen.state, session).textContent).not.toContain("Old model");
  expect(loading()).toBeTruthy();
  await vi.waitFor(() => answer({ result: { configOptions: model("b") } }));
  await change;
  expect(seen.state.changing).toBeNull();
  expect(chip(seen.state, session).textContent).toContain("New model");
  expect(loading()).toBeNull();
});

test("a refused change ends the loading and keeps the old name", async () => {
  const { session, seen, answer } = await open();
  const change = session.setOption("model", "b");
  await waitFor(() => expect(seen.state.changing).toBe("model"));
  answer({ error: { code: -32603, message: "no such model" } });
  await expect(change).rejects.toThrow("no such model");
  expect(chip(seen.state, session).textContent).toContain("Old model");
  expect(loading()).toBeNull();
});

test("a provider that is starting loads until its models are known", async () => {
  const { seen } = await open();
  const starting = { ...seen.state, phase: "starting", transcript: { ...seen.state.transcript, configOptions: null } } as SessionState;
  chip(starting);
  expect(loading()).toBeTruthy();
});
