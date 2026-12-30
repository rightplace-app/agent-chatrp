// Draws the page in Chrome at many pane widths and fails when anything is drawn outside its pane.
// `pnpm check:widths` runs every case; `node tests/pane-width/run.mjs <png> "chat=1&list=0&w=300" ...` draws some to a picture.
// Needs Chrome (or CHROME=<path>) and the rightplace-project checkout this package already links to.
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import { createRequire } from "node:module"; import { pathToFileURL } from "node:url"; import { spawn } from "node:child_process";
const [png, ...only] = process.argv.slice(2);
const here = import.meta.dirname, applet = path.resolve(here, "../.."), core = path.resolve(applet, "../../rightplace-project/apps/rightplace-core");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "agent-chat-widths-")), D = process.env.DIST ?? path.join(work, "dist"), prof = path.join(work, "profile");
const chromePath = process.env.CHROME ?? { darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" }[process.platform] ?? "google-chrome";
const req = createRequire(path.join(core, "package.json")), load = async (name) => import(pathToFileURL(req.resolve(name)).href);
const { build } = await load("vite"), tailwind = (await load("@tailwindcss/vite")).default;
const mod = (name) => path.join(applet, "node_modules", name);
if (!fs.existsSync(path.join(D, "frame.html"))) await build({ configFile: false, root: here, base: "./", cacheDir: path.join(work, "cache"), logLevel: "silent", esbuild: { jsx: "automatic" },
  plugins: [{ name: "fake-session", enforce: "pre", resolveId: (id, from) => (/acp\/session\.js$/.test(id) && from && !from.includes("pane-width") ? path.join(here, "fake-session.ts") : undefined) }, tailwind()],
  resolve: { dedupe: ["react", "react-dom"], alias: [
    { find: /^react$/, replacement: mod("react") }, { find: /^react\/(.*)$/, replacement: mod("react") + "/$1" },
    { find: /^react-dom$/, replacement: mod("react-dom") }, { find: /^react-dom\/(.*)$/, replacement: mod("react-dom") + "/$1" },
    { find: /^tailwindcss$/, replacement: path.join(core, "node_modules/tailwindcss/index.css") }] },
  build: { outDir: D, minify: false, rollupOptions: { input: path.join(here, "frame.html"), external: [/^@rightplace\/code-editor/], onwarn: () => {} } } });
const widths = [120, 180, 240, 280, 320, 360, 420, 480, 600, 760, 1000];
const kinds = only.length ? only : ["", "phase=starting", "phase=failed", "phase=turn", "phase=ready", "phase=ready&mode=short", "chat=1", "chat=1&open=1", "chat=1&perm=1&phase=turn", "chat=1&phase=auth", "phase=auth&signerror=1", "chat=1&phase=auth&signing=1", "click=list", "phase=ready&click=model", "phase=ready&click=folder", "phase=ready&click=folder&step=trust", "phase=ready&click=folder&step=outside", "chat=1&click=model", "phase=ready&text=/", "phase=ready&mention=1&text=@Kai+and+@Mira+check+this", "none=1", "chat=1&open=1&size=160", "chat=1&perm=1&phase=turn&size=160&width=full", "phase=ready&size=160", "settings=1&font=No+such+font", "chat=1&queue=1&phase=turn&git=1", "chat=1&queue=1&git=1&size=160", "phase=ready&git=1", "chat=1&image=1", "chat=1&actions=1", "chat=1&actions=side", "chat=1&reopen=1", "chat=1&reopen=2", "chat=1&find=second", "chat=1&temp=1&find=Found", "chat=1&calls=round&find=second+one+beside", "chat=1&calls=done&find=useful", "chat=1&reopen=1&find=Prompt+3", "chat=1&reopen=1&find=fills&next=3", "chat=1&reopen=1&find=fills&next=3&h=900", "chat=1&usage=1", "chat=1&phase=turn&use=1", "phase=ready&use=1&git=1", "chat=1&phase=turn&usage=1&click=context", "chat=1&usage=1&click=context", "chat=1&temp=1", "chat=1&temp=1&open=1", ...["working", "round", "confirm", "steps", "done"].map((c) => "chat=1&calls=" + c), "chat=1&calls=done&size=160"].flatMap((k) => ["0", "1"].map((l) => k + "&list=" + l));
// PART=1/3 runs a third of the cases, so that parts can run side by side. DIST=<folder> keeps the built page there and
// uses it when it is already built, so that parts share one build; empty the folder after a change to the page.
const [part, parts] = (process.env.PART ?? "1/1").split("/").map(Number);
const cases = kinds.flatMap((k) => (/w=/.test(k) ? [k] : widths.map((w) => k + "&w=" + w))).filter((_, i) => i % parts === part - 1);
const page = `<!doctype html><body style="margin:0;background:#888;display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start"><script>
const cases=${JSON.stringify(cases)}, shot=${!!only.length}, res=[]; let i=0, live=0;
function next(){ while(live<(shot?99:28)&&i<cases.length){ const c=cases[i++], f=document.createElement('iframe'); live++; f.name=c; f.style='border:0;background:#fff;height:'+(new URLSearchParams(c).get('h')??620)+'px;width:'+new URLSearchParams(c).get('w')+'px'; f.src='frame.html?'+c; f.timer=setTimeout(()=>done(f,{q:c,err:'timeout'}),20000); document.body.append(f);} if(!live&&i>=cases.length) fetch('/result',{method:'POST',body:JSON.stringify(res)}); }
function done(f,d){ if(f.dead)return; f.dead=1; clearTimeout(f.timer); res.push(d); live--; if(!shot) f.remove(); next(); }
addEventListener('message',e=>{ const f=[...document.querySelectorAll('iframe')].find(f=>f.contentWindow===e.source); if(f&&e.data&&e.data.q) done(f,e.data); }); next();</script>`;
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" };
let ws, chrome;
const srv = http.createServer((q, r) => {
  const p = new URL(q.url, "http://x").pathname;
  if (p === "/") { r.setHeader("content-type", "text/html"); return r.end(page); }
  if (p === "/result") { let b = ""; q.on("data", (d) => (b += d)); q.on("end", async () => { r.end(); await finish(JSON.parse(b)); }); return; }
  const f = path.join(D, p); if (!fs.existsSync(f)) { r.statusCode = 404; return r.end(); }
  r.setHeader("content-type", types[path.extname(f)] ?? "application/octet-stream"); r.end(fs.readFileSync(f));
}).listen(0, "127.0.0.1", async () => {
  const url = `http://127.0.0.1:${srv.address().port}/`;
  chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + prof, "--no-first-run", "--window-size=1900,1400", url], { stdio: ["ignore", "ignore", "pipe"] });
  setTimeout(() => { console.log("Chrome gave no answer in time"); chrome.kill(); process.exit(1); }, 110000);
});
async function finish(res) {
  if (png && png !== "-") {
    const port = fs.readFileSync(prof + "/DevToolsActivePort", "utf8").split("\n")[0];
    const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page");
    ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    const got = new Promise((r) => (ws.onmessage = (m) => r(JSON.parse(m.data)))); ws.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } }));
    fs.writeFileSync(png, Buffer.from((await got).result.data, "base64"));
  }
  const bad = res.filter((x) => x.err || x.n || x.away > 2 || x.hid?.length || (!x.box && !/none=1|settings=1/.test(x.q)) || (x.row && x.row[0] > x.row[1] + 1));
  console.log(`${res.length} cases, ${bad.length} bad`); for (const b of bad.slice(0, +process.env.N || 40)) console.log(JSON.stringify(b));
  chrome.once("exit", () => { try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome still closing: the system clears its temporary folder */ } process.exit(bad.length ? 1 : 0); }); chrome.kill();
}
