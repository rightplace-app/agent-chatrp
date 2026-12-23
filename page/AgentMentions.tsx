/** "@Name" of an agent, in its colour, in the message box and in what was sent; what it is shows on hover. */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AgentFace } from "./AgentCallCards.js";
import { agentMentions } from "./acp/calls.js";

/** What marking a name needs of an agent. */
type Painted = Pick<MentionedAgent, "name" | "color">;
export interface MentionedAgent { id: string; name: string; role: string | null; color: string | null; providerName?: string | null }
/** The agents a chat can name; empty where none can be called. */
export const MentionsContext = createContext<readonly MentionedAgent[]>([]);

const colorOf = (agent: Pick<MentionedAgent, "color">) => (/^#[0-9a-f]{6}$/i.test(agent.color ?? "") ? agent.color!.toLowerCase() : "#64748b");
/** The agent's colour, moved toward the text's own so that it reads on a light and on a dark page. */
const paint = (color: string, text: string) => `color: color-mix(in srgb, ${color} 70%, ${text}); background-color: color-mix(in srgb, ${color} 16%, transparent);`;

/** Text with its agents marked. */
export function MentionText({ text }: { text: string }) {
  const agents = useContext(MentionsContext);
  const found = useMemo(() => agentMentions(text, agents), [text, agents]);
  if (!found.length) return <>{text}</>;
  let at = 0;
  return (
    <>
      {found.map(({ from, to, agent }) => {
        const before = text.slice(at, from);
        at = to;
        const color = colorOf(agent);
        return (
          <span key={from}>
            {before}
            <span className="comp-agent-mention rounded px-0.5 font-medium" data-rp-id={agent.id} data-rp-type="agent" data-rp-label={agent.name}
              style={{ color: `color-mix(in srgb, ${color} 70%, currentColor)`, backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)` }}>{text.slice(from, to)}</span>
          </span>
        );
      })}
      {text.slice(at)}
    </>
  );
}

interface Hit { range: Range; agent: Painted }
/** The agents written in each message box now, by the box's element. */
const written = new Map<HTMLElement, Hit[]>();

/** `from` to `to` of an element's text as a DOM range. */
function rangeOf(el: Element, from: number, to: number): Range | null {
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  let started = false;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const end = at + node.length;
    if (!started && from < end) { range.setStart(node, from - at); started = true; }
    if (started && to <= end) { range.setEnd(node, to - at); return range; }
    at = end;
  }
  return null;
}

/**
 * Marks the agents in the message box. The box is the shared Markdown editor,
 * whose elements are its own, so the marks are CSS highlights over its text;
 * a web view without them shows the names plain.
 */
export function useMentionHighlight(boxRef: RefObject<HTMLElement | null>, styleRef: RefObject<HTMLStyleElement | null>, agents: readonly Painted[]) {
  useEffect(() => {
    const box = boxRef.current;
    const content = box?.querySelector(".cm-content");
    if (!box || !content || !agents.length) return;
    const registry = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined" ? CSS.highlights : null;
    const nameOf = (agent: Painted) => `comp-agent-mention-${colorOf(agent).slice(1)}`;
    const clear = () => {
      for (const { range, agent } of written.get(box) ?? []) registry?.get(nameOf(agent))?.delete(range);
      written.delete(box);
    };
    const mark = () => {
      clear();
      const hits: Hit[] = [];
      for (const line of content.querySelectorAll(".cm-line")) {
        for (const { from, to, agent } of agentMentions(line.textContent ?? "", agents)) {
          const range = rangeOf(line, from, to);
          if (range) hits.push({ range, agent });
        }
      }
      if (!hits.length) return;
      written.set(box, hits);
      if (!registry) return;
      const text = getComputedStyle(content).color;
      const rules = [...new Set(hits.map(({ agent }) => `::highlight(${nameOf(agent)}) { ${paint(colorOf(agent), text)} }`))].join("\n");
      if (styleRef.current && styleRef.current.textContent !== rules) styleRef.current.textContent = rules;
      for (const { range, agent } of hits) {
        const name = nameOf(agent);
        if (!registry.has(name)) registry.set(name, new Highlight());
        registry.get(name)!.add(range);
      }
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(content, { childList: true, characterData: true, subtree: true });
    return () => { observer.disconnect(); clear(); };
  }, [boxRef, styleRef, agents]);
}

const TIP_WIDTH = 240;

/** What the "@Name" under the pointer is. Placed in `areaRef`, a positioned element. */
export function AgentTip({ areaRef }: { areaRef: RefObject<HTMLElement | null> }) {
  const agents = useContext(MentionsContext);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const [tip, setTip] = useState<{ agent: MentionedAgent; left: number; bottom: number; width: number } | null>(null);
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    let shown: string | null = null;
    const show = (id: string | undefined, rect?: DOMRect) => {
      const agent = agentsRef.current.find((a) => a.id === id);
      const key = agent && rect ? `${agent.id}:${Math.round(rect.left)}:${Math.round(rect.top)}` : null;
      if (key === shown) return;
      shown = key;
      if (!agent || !rect) { setTip(null); return; }
      const around = area.getBoundingClientRect();
      const width = Math.min(TIP_WIDTH, around.width - 16);
      setTip({ agent, width, left: Math.max(8, Math.min(rect.left - around.left, around.width - width - 8)), bottom: around.bottom - rect.top + 6 });
    };
    const onMove = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const sent = target?.closest<HTMLElement>(".comp-agent-mention");
      if (sent) { show(sent.dataset.rpId, sent.getClientRects()[0]); return; }
      const box = target?.closest<HTMLElement>(".comp-agent-chat-composer__box");
      for (const { range, agent } of (box && written.get(box)) || []) {
        const rect = [...range.getClientRects()].find((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
        if (rect) { show(agentsRef.current.find((a) => a.name === agent.name)?.id, rect); return; }
      }
      show(undefined);
    };
    const hide = () => show(undefined);
    area.addEventListener("mousemove", onMove);
    area.addEventListener("mouseleave", hide);
    area.addEventListener("keydown", hide);
    area.addEventListener("scroll", hide, true);
    return () => {
      area.removeEventListener("mousemove", onMove);
      area.removeEventListener("mouseleave", hide);
      area.removeEventListener("keydown", hide);
      area.removeEventListener("scroll", hide, true);
    };
  }, [areaRef]);
  if (!tip) return null;
  const { agent } = tip;
  return (
    <div role="tooltip" className="comp-agent-tip pointer-events-none absolute z-30 flex items-start gap-2 rounded-lg border border-border bg-popover px-2.5 py-2 text-popover-foreground shadow-lg"
      style={{ left: tip.left, bottom: tip.bottom, maxWidth: tip.width }}>
      <AgentFace profile={{ id: agent.id, name: agent.name, color: colorOf(agent) }} />
      <span className="comp-agent-tip__text min-w-0">
        <span className="comp-agent-tip__name block truncate font-medium">{agent.name}</span>
        <span className="comp-agent-tip__kind block truncate opacity-70">{agent.providerName ? `Agent on ${agent.providerName}` : "Agent"}</span>
        {agent.role && <span className="comp-agent-tip__role line-clamp-2 wrap-anywhere">{agent.role}</span>}
      </span>
    </div>
  );
}
