// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AgentChatApp from "../page/AgentChatApp.js";
import { FolderPicker } from "../page/FolderPicker.js";

const FOLDER = "rightplace/agent-chats/rightplace-chat";

afterEach(cleanup);

function show(resource: unknown) {
  const listSavedAgents = vi.fn(async ({ projectId }: { projectId: string }) => ({ available: true, agents: [{ id: `${projectId}/a`, name: `Agent of ${projectId}` }], teams: [] }));
  const ctx = {
    resourceId: "r1", projectId: "default",
    methods: {
      "@rightplace/agent-chat.listAgents": async () => ({ agents: [{ id: "claude-code", name: "Claude Code", kind: "agent" }] }),
      "@rightplace/agent-chat.listChats": async () => ({ chats: [] }),
      "@rightplace/agent-chat.listCalls": async () => ({ calls: [], used: [] }),
      "@rightplace/agent-chat.gitState": async () => ({ state: null }),
      "@rightplace/agent-chat.listSavedAgents": listSavedAgents,
    },
    sdk: {
      events: { listen: async () => () => {}, emit: async () => {} },
      viewState: { get: async () => null, set: async () => {}, delete: async () => {} },
      resources: { get: async () => resource, listByType: async () => [{ id: "x", projectId: "site" }, { id: "y", projectId: "shop" }] },
    },
  };
  render(<AgentChatApp ctx={ctx as never} />);
  return { listSavedAgents, asked: () => listSavedAgents.mock.calls.map(([params]) => params.projectId) };
}

test("RightPlace's own chat starts in its own folder and calls the agents of every project", async () => {
  const { asked } = show({ origin: "core/app-resource", configJson: JSON.stringify({ folderPath: FOLDER }) });
  expect((await screen.findByTitle("Folder the provider runs in: RightPlace Chat folder")).textContent).toBe("RightPlace Chat folder");
  await waitFor(() => expect(asked()).toEqual(expect.arrayContaining(["site", "shop"])));
});

test("a chat the person added starts in the project folder and calls the agents of its project", async () => {
  const { asked } = show({ origin: null, configJson: JSON.stringify({ folderPath: FOLDER }) });
  expect((await screen.findByTitle("Folder the provider runs in: Project folder")).textContent).toBe("Project folder");
  await waitFor(() => expect(asked()).toContain("default"));
  expect(asked()).not.toContain("site");
});

test("the folder tree of RightPlace's own chat begins at its folder, not at the one around it", async () => {
  const listFolders = vi.fn(async (path: string) => (path === FOLDER ? ["drafts"] : []));
  const onPick = vi.fn();
  render(<FolderPicker open onClose={() => {}} value={FOLDER} onPick={onPick} listFolders={listFolders} rootName="RightPlace Chat folder" rootFolder={FOLDER} />);
  fireEvent.click(await screen.findByRole("treeitem", { name: /drafts/ }));
  expect(listFolders.mock.calls.map(([path]) => path)).not.toContain("");
  expect(screen.getAllByRole("treeitem").map((row) => row.textContent)).toEqual(["RightPlace Chat folder", "drafts"]);
});
