import { expect, it } from "vitest";
import { clickable, signInLabel } from "../page/SignIn";

it("offers the methods a click can start, named as the providers name them (read 2026-12-23)", () => {
  const labels = (methods: Parameters<typeof clickable>[0]) => clickable(methods).map((m) => signInLabel(m.name));
  expect(labels([{ id: "grok.com", name: "Grok" }])).toEqual(["Sign in with Grok"]);
  expect(labels([{ id: "api-key", name: "API Key", _meta: { "api-key": { provider: "openai" } } }, { id: "chat-gpt", name: "ChatGPT" }])).toEqual(["Sign in with ChatGPT"]);
  expect(labels([{ id: "oauth-personal", name: "Continue with Google" }, { id: "gemini-api-key", name: "Gemini API key" }, { id: "terminal-login", name: "Log in from the terminal", type: "terminal" }])).toEqual(["Continue with Google"]);
  expect(labels([{ id: "devin-browser", name: "Log in with browser" }])).toEqual(["Log in with browser"]);
  expect(labels([{ id: "claude-ai-login", name: "Claude Subscription", type: "terminal" }])).toEqual([]);
});
