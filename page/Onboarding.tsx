import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@rightplace/ui";
import { ProviderMark } from "./providerMarks.js";
import { ProviderReel } from "./ProviderReel.js";

/** What can be turned on in Settings > Providers, by Core's icon name; the order they are shown in. */
const PROVIDERS = [
  { icon: "claude-code", name: "Claude Code" },
  { icon: "codex", name: "Codex" },
  { icon: "antigravity", name: "Antigravity" },
  { icon: "opencode", name: "OpenCode" },
  { icon: "hermes", name: "Hermes" },
  { icon: "grok-build", name: "Grok Build" },
  { icon: "devin", name: "Devin" },
  { icon: "local-models", name: "Local Models" },
] as const;

/** The name of a provider that is not in the list now, by its id. */
export const providerName = (id: string): string => (id === "rp-operation" || id === "rightplace-agent" ? "RightPlace Agent" : PROVIDERS.find((p) => p.icon === id)?.name ?? id);

/**
 * One light runs around the badges in turn, left to right, then rests. The
 * colours and the turning edge are those of Core's GlowEdge, which an Applet
 * cannot import; the turn of each badge (`--i`) is what differs.
 */
const STYLE = `
@property --ac-angle { syntax: "<angle>"; initial-value: 0deg; inherits: false; }
@keyframes ac-edge-turn { 0% { --ac-angle: 0deg; opacity: 0; } 3% { opacity: 1; } 22% { opacity: 1; } 28%, 100% { --ac-angle: 400deg; opacity: 0; } }
.comp-agent-chat-onboarding__badge {
  position: relative; border-radius: 1.25rem; background: var(--card);
  border: 1px solid color-mix(in srgb, var(--foreground) 14%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--foreground) 10%, transparent), 0 10px 24px -14px rgb(0 0 0 / 0.55);
}
.comp-agent-chat-onboarding__badge::before, .comp-agent-chat-onboarding__badge::after {
  content: ""; position: absolute; inset: -1.5px; padding: 1.5px; border-radius: inherit; pointer-events: none; opacity: 0;
  background: conic-gradient(from var(--ac-angle), transparent 0deg 170deg, #22d3ee 245deg, var(--foreground) 300deg, #a855f7 345deg, transparent 360deg);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); mask-composite: exclude;
  animation: ac-edge-turn 7s linear calc(var(--i) * 0.55s + 0.3s) infinite;
}
.comp-agent-chat-onboarding__badge::before { filter: blur(7px); padding: 3px; }
@media (prefers-reduced-motion: reduce) {
  .comp-agent-chat-onboarding__badge::before, .comp-agent-chat-onboarding__badge::after { animation: none; opacity: 0.55; }
}
`;

/** Below this width (px) one mark at a time is shown: the widget is 180 to 450 px wide (owner, 2026-12-28). */
const NARROW = 460;

/**
 * The first screen while no provider is turned on. It goes away by itself: the page reads the list again every few seconds.
 * Narrow, as in the widget, one mark at a time stands in the middle in place of the row of badges.
 */
export function Onboarding({ onSetUp, hint }: { onSetUp: () => void; hint: boolean }) {
  const page = useRef<HTMLDivElement>(null);
  // One of the two is drawn, never both: a mark's colours are named by id, and a copy that is not shown would take them away from the other.
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = page.current;
    if (!element) return;
    const measure = () => setNarrow(element.clientWidth > 0 && element.clientWidth < NARROW);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={page} className="comp-agent-chat-onboarding @container relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
      <style>{STYLE}</style>
      <div className={`comp-agent-chat-onboarding__column mx-auto flex min-h-full w-full max-w-4xl flex-col items-center justify-center text-center ${narrow ? "px-3 py-5" : "px-5 py-10"}`}>
        {narrow ? <ProviderReel providers={PROVIDERS} /> : <div className="comp-agent-chat-onboarding__stage relative w-full">
          <ul className="comp-agent-chat-onboarding__badges relative mx-auto grid w-fit grid-cols-4 gap-x-4 gap-y-6 @3xl:grid-cols-8" aria-label="Providers you can turn on">
            {PROVIDERS.map((p, i) => (
              <li key={p.icon} className="comp-agent-chat-onboarding__provider flex w-20 flex-col items-center gap-2.5">
                <span className="comp-agent-chat-onboarding__badge flex size-[4.5rem] items-center justify-center" style={{ "--i": i } as CSSProperties}>
                  <ProviderMark icon={p.icon} size={34} />
                </span>
                <span className="comp-agent-chat-onboarding__name w-full leading-tight opacity-80">{p.name}</span>
              </li>
            ))}
          </ul>
        </div>}
        <h2 className={`comp-agent-chat-onboarding__title relative font-semibold tracking-tight text-balance ${narrow ? "mt-4 text-lg leading-snug" : "mt-10 text-2xl"}`}>Chat with the agents on this computer</h2>
        <p className={`comp-agent-chat-onboarding__text relative max-w-md text-pretty opacity-80 ${narrow ? "mt-1.5" : "mt-3"}`}>
          Turn on at least one provider to start.{narrow ? "" : " They run here, with the accounts you already use."}
        </p>
        <Button size="lg" className={`comp-agent-chat-onboarding__setup relative ${narrow ? "mt-4" : "mt-7"}`} onClick={onSetUp}>Set up providers</Button>
        {hint && (
          <p className="comp-agent-chat-onboarding__hint relative mt-3 opacity-80" role="status">Open Settings, then choose Providers.</p>
        )}
      </div>
    </div>
  );
}
