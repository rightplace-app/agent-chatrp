// Mounts the real page with a fixed session in a pane of this frame's width and reports what is drawn outside it.
import "./frame.css";
import { mount } from "../../page/mount.js";
const q = new URLSearchParams(location.search);
const chat = q.get("chat") === "1";
// use=1: the model runs on this computer, and its processor and memory use shows.
const provider = q.get("use") ? "rightplace-agent" : q.get("usage") ? "claude-code" : "claude";
const chats = [{ id: "c1", agentId: provider, agentSessionId: "s", title: "A chat with a rather long title that does not fit", createdAt: 1, lastUsedAt: Date.now() }];
const A = "@rightplace/agent-chat.";
const agents = [{ id: provider, name: "Claude Code Agent", icon: "claude", version: "2.1.18-beta" }];
// size=160, width=full, font=Georgia: the saved appearance; settings=1: the Appearance section instead of the chat.
const look = JSON.stringify({ textSize: Number(q.get("size") ?? 120), width: q.get("width") ?? "medium", font: q.get("font") ?? "", codeFont: "" });
// queue=1: messages wait, paused with the longest reason; git=1: the folder is in a repository with worktrees.
const queued = (n: number, text: string, state = "queued", files = 0) => ({ id: "q" + n, state, createdAt: Date.now(), claimedAt: Date.now(), requestId: 1, startSeq: 1, message: { text, typed: text, attachments: Array.from({ length: files }, (_, i) => ({ id: "a" + i, name: "a.png" })) } });
const queue = { paused: "turn:max_turn_requests", rows: [queued(1, "Sending this one", "sending"), queued(2, "Then run every test in the repository and fix what fails, one by one", "queued", 3), queued(3, "https://example.com/" + "a-long-address-without-a-break".repeat(6))] };
// calls=: agents called from the chat: working, round (they have answered and the person looks), confirm, steps or done (a team).
const calls = q.get("calls");
const LONG = "averyveryveryverylongunbrokenidentifierwithoutanyspacesinitatallthatneverends_0123456789";
const NAMES = ["Kai with a rather long name of an agent", "Mira", "Noor"];
const answer = `I would keep the old export and add a second one beside it, since ${LONG} is read elsewhere.\n\n- one\n- two`;
const step = (name: string, ...agents: string[]) => ({ name, readings: 1, agents: agents.map((agent) => ({ agent, part: `Look at ${LONG} and say what is wrong with it` })) });
const plan = { id: "p", name: "Build, check and only then write it down", when: "New work", steps: [step("Make it, in small tested changes", "a0", "a1"), step(LONG, "a2")] };
const run = calls && ["confirm", "steps", "done"].includes(calls) ? { token: "t", team: "k/team", name: "The team for features of the second kind", leader: "k/a2", members: NAMES.map((name, i) => ({ id: "a" + i, name, role: null })), plans: [plan, { ...plan, id: "p2", name: "Look only" }], phase: calls, plan, isNew: calls !== "steps", why: `None of the plans fits ${LONG}.`, judged: calls === "done" ? ["useful, and it found the hole in the old export before it was built", LONG] : undefined, result: "It works." } : null;
const calling = (i: number, state: string, more: object = {}) => ({ id: "call" + i, groupId: "g", parentChatId: "c1", chatId: "k" + (i % 3), agent: "k/a" + (i % 3), madeBy: "person", request: "Look at it", text: `@Kai with a rather long name of an agent look at ${LONG}`, state, report: state === "reported" ? answer : null, createdAt: Date.now() - 90000, claimedAt: Date.now() - 90000, stage: 1, readings: 2, decider: "person", team: run, step: 0, ...more });
const rows = !calls ? [] : run ? [calling(2, "reported"), ...(calls === "confirm" ? [] : [calling(0, "reported", { step: 1 }), calling(1, calls === "done" ? "reported" : "failed", { step: 1, report: "Error: " + LONG }), calling(5, calls === "done" ? "reported" : "running", { step: 2 })])].map((c) => ({ ...c, delivered: calls === "done" }))
  : [0, 1, 2].map((i) => calling(i, calls === "round" ? "reported" : "running", calls === "round" ? { stage: 3 } : {}));
if (calls) chats.push(...NAMES.map((name, i) => ({ ...chats[0]!, id: "k" + i, title: "Look at it", parentChatId: "c1", profile: { id: "k/a" + i, name, color: "#0d9488" } }) as (typeof chats)[0]));
const extra: Record<string, () => Promise<unknown>> = {
  [A + "listQueue"]: async () => (q.get("queue") ? queue : { rows: [], paused: null }),
  [A + "gitState"]: async () => ({ repository: null }),
  ...(calls ? { [A + "listCalls"]: async () => ({ calls: rows, used: [] }) } : {}),
  // mention=1: the project has agents, and the pointer is on the first one named in the box.
  ...(q.get("mention") ? { [A + "listSavedAgents"]: async () => ({ available: true, agents: [
    { id: "k", resourceId: "k", name: "Kai", role: "Builds. Small, tested changes, one after the other, with a check for each.", color: "#0d9488", provider: "claude" },
    { resourceId: "m", name: "Mira", role: null, color: "#2563eb", provider: null }] }) } : {}),
  ...(q.get("git") ? {
    [A + "gitState"]: async () => ({ repository: "/work/repo", branch: "feature/a-branch-with-a-rather-long-name", detached: false, changed: 128, ahead: 2, behind: 1 }),
    [A + "listWorktrees"]: async () => ({ worktrees: [{ name: "fix-the-login-of-the-second-kind-k3f9", path: "/h/w", branch: "chat/fix-the-login-of-the-second-kind-k3f9", valid: true, locked: true, lockReason: "RightPlace Agent Chat: Fix the login of the second kind", changedFiles: 3, untrackedFiles: 1 }] }),
  } : {}),
};
let asked = 0;
const ctx: any = { tabPath: q.get("settings") ? "appearance" : undefined, resourceId: "r1", methods: { [A + "listAgents"]: async () => ({ agents: q.get("none") ? [] : agents }), [A + "listChats"]: async () => ({ chats }), [A + "listFolders"]: async ({ path }: any) => ({ folders: path ? (path.split("/").length > 6 ? [] : ["apps", "docs", "packages"]) : ["a-folder-with-a-rather-long-name-inside-the-project", "rightplace"] }), ...extra }, projectId: "p1",
  sdk: { ...(q.get("use") ? { models: { list: async () => ({ models: [{ id: "x", on: true, memoryBytes: 2040109466, cpuPercent: 100 }] }) } } : {}), dialog: { openFile: async () => "/Users/x/Dev/another-repository-with-a-long-name" }, appletState: { get: async (a: any) => (a?.scopeKey === "recentFolders" ? JSON.stringify([{ path: "/Users/x/Dev/a-website-with-a-rather-long-name", count: 5, at: Date.now() }, { path: "/Users/x/Dev/notes", count: 2, at: Date.now() }]) : look), set: async () => {} }, events: { listen: async () => () => {}, emit: async () => {} },
    viewState: { get: async (k: string) => (chat && k === "lastChatId" ? "c1" : q.get("actions") && k === "chapters:c1" ? [{ n: 1, text: "second" }] : null), set: async () => {}, delete: async () => {} },
    // call=1 (with mention=1): an agent's page asked for a new chat with it.
    workspaces: { updateTab: async () => {}, ...(q.get("call") ? { takeSeed: async () => (asked++ ? null : { call: "k" }) } : {}), ...(q.get("list") === "1" ? {} : { setSidebar: async () => true, onSidebarAction: () => () => {} }) } } };
if (q.get("dark")) document.documentElement.classList.add("dark"); else document.documentElement.classList.add("light");
mount(document.getElementById("root")!, ctx);
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
(async () => {
  const typed = q.get("text") ?? "hi";
  await sleep(500);
  if (!chat && q.get("phase")) {
    const ta: any = document.querySelector("[contenteditable=true], textarea");
    if (ta?.tagName === "TEXTAREA") { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, typed); ta.dispatchEvent(new Event("input", { bubbles: true })); }
    else if (ta) { ta.focus(); document.execCommand("insertText", false, typed); }
  }
  // Typed where the page put the cursor.
  if (q.get("call")) { await sleep(1500); document.execCommand("insertText", false, typed); }
  if (q.get("open")) for (const b of document.querySelectorAll<HTMLElement>(".comp-agent-chat-item__toggle, .comp-agent-chat-section__more")) b.click();
  await sleep(700);
  if (q.get("open")) for (const b of document.querySelectorAll<HTMLElement>(".comp-agent-chat-item__steps .comp-agent-chat-item__toggle")) b.click();
  await sleep(500);
  if (q.get("mention")) {
    const line = document.querySelector(".cm-line");
    const r = document.createRange();
    if (line) { r.selectNodeContents(line); const at = r.getClientRects()[0]!; line.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: at.left + 6, clientY: at.top + 6 })); }
    await sleep(200);
  }
  const click = q.get("click");
  // A menu opens on the pointer, not on click().
  if (click === "context") { document.querySelector(".comp-agent-chat-context")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })); await sleep(600); }
  if (click) { document.querySelector<HTMLElement>({ list: ".comp-agent-chat-app__list-toggle", model: ".comp-agent-chat-composer__provider", folder: ".comp-agent-chat-composer__folder--pick" }[click] ?? "none")?.click(); await sleep(600); }
  // actions=1: the answer's actions and a chapter; actions=side: also the side chat.
  if (q.get("actions") === "side") { document.querySelector<HTMLElement>('[aria-label="Ask in a side chat"]')?.click(); await sleep(400); }
  // image=1: the first image of the chat, enlarged.
  if (q.get("image")) { document.querySelector<HTMLElement>(".comp-agent-chat-image")?.click(); await sleep(400); }
  // step=trust: a folder outside the project was opened, the question shows; step=outside: it was trusted.
  const step = q.get("step");
  if (step) { document.querySelector<HTMLElement>(".comp-agent-chat-folders__open")?.click(); await sleep(400); }
  if (step === "outside") { document.querySelector<HTMLElement>(".comp-agent-chat-trust__yes")?.click(); await sleep(400); }
  // find=<words>: Find is opened with the keys, the words are typed, and the place it went to can be read.
  const words = q.get("find");
  if (words) {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }));
    await sleep(300);
    const field = document.querySelector<HTMLInputElement>(".comp-find-bar__input");
    if (field) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, words); field.dispatchEvent(new Event("input", { bubbles: true })); }
    await sleep(500);
    for (let n = Number(q.get("next") ?? 0); n > 0; n -= 1) { document.querySelector<HTMLElement>(".comp-find-bar__next")?.click(); await sleep(300); }
  }
  // Every element drawn past the pane, unless an ancestor (inside the page) clips or scrolls it.
  const W = document.getElementById("root")!.clientWidth, out: any[] = [];
  const names = (e: Element) => (typeof e.className === "string" ? e.className.split(" ").find((c) => c.includes("comp-") ) : "") || e.tagName.toLowerCase();
  for (const e of document.querySelectorAll("#root *, .comp-modal, .comp-modal *, .comp-agent-chat-context__popup, .comp-agent-chat-context__popup *")) {
    const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
    let right = r.right, left = r.left;
    for (let p = e.parentElement; p && p.id !== "root" && p !== document.body; p = p.parentElement) {
      if (!p.classList.contains("comp-agent-chat-app") && getComputedStyle(p).overflowX !== "visible") { const c = p.getBoundingClientRect(); if (right > c.right) right = c.right; left = Math.max(left, c.left); }
    }
    if (right > W + 0.5 || left < -0.5) out.push([names(e), Math.round(r.left), Math.round(r.right)]);
  }
  const box = document.querySelector(".comp-agent-chat-composer__box")?.getBoundingClientRect();
  const row = document.querySelector(".comp-agent-chat-composer__row") as HTMLElement | null;
  // Scrolling boxes that hide part of the page sideways.
  const hid = [...document.querySelectorAll<HTMLElement>("#root .comp-agent-chat-thread__scroll, #root main, #root .comp-agent-chat-composer__box, .comp-modal, .comp-agent-chat-picker__main, .comp-agent-chat-picker__models, .comp-agent-chat-context__popup")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => names(e) + ":" + e.scrollWidth + ">" + e.clientWidth);
  const clipped = (e: Element, top: Element) => { for (let p = e.parentElement; p && p !== top; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible") return true; return false; };
  const sc = document.querySelector<HTMLElement>(".comp-agent-chat-thread__scroll");
  if (q.get("reopen")) await sleep(1200);
  // How far a reopened chat is from its end, and whether it offers to go there.
  const away = q.get("reopen") && !words && sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) + (document.querySelector(".comp-agent-chat-thread__new") ? 1e6 : 0) : 0; const wide: any[] = [];
  if (sc && sc.scrollWidth > sc.clientWidth + 1) for (const e of sc.querySelectorAll("*")) if (!clipped(e, sc) && e.getBoundingClientRect().right > sc.getBoundingClientRect().left + sc.clientWidth + 1) wide.push(names(e) + "<" + names(e.parentElement!));
  // calls= and temp=1 must have drawn what they are for.
  for (const [asked, drawn] of [[run, ".comp-team-block"], [calls && !run, ".comp-agent-call"], [q.get("temp"), "[data-rp-type='agent-chat.temporary-agent']"]] as const) if (asked && !document.querySelector(drawn)) out.push(["not drawn: " + drawn, 0, 0]);
  // click=context must have opened the gauge's popup.
  if (click === "context" && !document.querySelector(".comp-agent-chat-context__popup")) out.push(["no context popup", 0, 0]);
  if (words) {
    const bar = document.querySelector(".comp-find-bar"), seen = sc?.getBoundingClientRect();
    const now = [...(CSS.highlights.get("rp-find-now") ?? [])][0] as Range | undefined, at = now?.getBoundingClientRect();
    if (!bar || !at || !seen) out.push(["find: " + (bar?.querySelector(".comp-find-bar__count")?.textContent ?? "no bar"), 0, 0]);
    else {
      if (bar.classList.contains("comp-find-bar--docked") !== (sc!.parentElement!.clientWidth < 560 || sc!.parentElement!.clientHeight < 580)) out.push(["find: the bar stands in the wrong place", Math.round(seen.width), 0]);
      const over = bar.classList.contains("comp-find-bar--floating") ? bar.getBoundingClientRect() : null;
      // Words over several lines may be longer than a very small view: their first line is what has to be read.
      if (at.top < seen.top || Math.min(at.bottom, at.top + 18) > seen.bottom || (over && at.top < over.bottom && at.right > over.left)) out.push(["find: the place is covered", Math.round(at.top), Math.round(at.bottom)]);
    }
  }
  parent.postMessage({ q: location.search, wide: wide.slice(0, 6), w: W, box: box && [Math.round(box.left), Math.round(box.right)], row: row && [row.scrollWidth, row.clientWidth], n: out.length, out: out.slice(0, 5), hid, away }, "*");
})();
window.addEventListener("error", (e) => parent.postMessage({ q: location.search, err: String(e.message) }, "*"));
