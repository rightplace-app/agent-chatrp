import { expect, test, vi } from "vitest";
import { homeOf, projectsWithAgents, PROJECT_HOME, readHome } from "../page/home.js";

const own = { origin: "core/app-resource", configJson: JSON.stringify({ folderPath: "rightplace/agent-chats/rightplace-chat" }) };

test("a chat the person added starts in the project folder", async () => {
  expect(await readHome({ get: async () => ({ origin: null, configJson: own.configJson }) }, "r")).toEqual(PROJECT_HOME);
  expect(await readHome({ get: async () => null }, "r")).toEqual(PROJECT_HOME);
  // A host without the call, and a view without a Resource.
  expect(await readHome({}, "r")).toEqual(PROJECT_HOME);
  expect(await readHome({ get: async () => own }, undefined)).toEqual(PROJECT_HOME);
});

test("RightPlace's own starts in its own folder, and nowhere when that is not known", async () => {
  expect(await readHome({ get: async () => own }, "r")).toEqual({ folder: "rightplace/agent-chats/rightplace-chat", own: true });
  for (const configJson of ["{}", "not json", undefined]) {
    await expect(readHome({ get: async () => ({ ...own, configJson }) }, "r")).rejects.toThrow("could not be read");
  }
});

test("a refusal right after the page opened is tried again, and said when it lasts", async () => {
  const wait = vi.fn(async () => {});
  const get = vi.fn().mockRejectedValueOnce(new Error("Scope 'resources:read' not granted")).mockResolvedValue(own);
  expect((await homeOf({ get }, "r", wait)).own).toBe(true);
  expect(wait).toHaveBeenCalledTimes(1);
  await expect(homeOf({ get: async () => { throw new Error("no"); } }, "r", wait)).rejects.toThrow("no");
});

test("the projects with agents are named once", async () => {
  expect(await projectsWithAgents({ listByType: async () => [{ projectId: "a" }, { projectId: "b" }, { projectId: "a" }] })).toEqual(["a", "b"]);
  expect(await projectsWithAgents(undefined)).toEqual([]);
});
