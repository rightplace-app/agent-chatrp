import type { CSSProperties } from "react";
import { Button } from "@rightplace/ui";
import { HARNESS } from "./harness.js";
import { ProviderMark } from "./providerMarks.js";

/** What can be turned on in Settings > Providers, by Core's icon name; the order they are shown in. */
const PROVIDERS = [
  { icon: "claude-code", name: "Claude Code" },
  { icon: "codex", name: "Codex" },
  { icon: "antigravity", name: "Antigravity" },
  { icon: "opencode", name: "OpenCode" },
  { icon: "hermes", name: "Hermes" },
  { icon: "grok-build", name: "Grok Build" },
  { icon: "devin", name: "Devin" },
  { icon: "rightplace", name: HARNESS },
] as const;

/**
 * One light runs around the badges in turn, left to right, then rests. The
 * colours and the turning edge are those of Core's GlowEdge, which an Applet
 * cannot import; the turn of each badge (`--i`) is what differs.
 */
const STYLE = `
@property --ac-angle { syntax: "<angle>"; initial-value: 0deg; inherits: false; }
@keyframes ac-edge-turn { 0% { --ac-angle: 0deg; opacity: 0; } 3% { opacity: 1; } 22% { opacity: 1; } 28%, 100% { --ac-angle: 400deg; opacity: 0; } }
.comp-agent-chat-onboarding__glow {
  position: absolute; pointer-events: none; inset: -9rem -8rem;
  background:
    radial-gradient(38% 46% at 32% 52%, color-mix(in srgb, #22d3ee 26%, transparent), transparent 72%),
    radial-gradient(42% 50% at 66% 48%, color-mix(in srgb, #a855f7 28%, transparent), transparent 72%);
  filter: blur(28px);
}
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

/** The first screen while no provider is turned on. It goes away by itself: the page reads the list again every few seconds. */
export function Onboarding({ onSetUp, hint }: { onSetUp: () => void; hint: boolean }) {
  return (
    <div className="comp-agent-chat-onboarding @container relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
      <style>{STYLE}</style>
      <div className="comp-agent-chat-onboarding__column mx-auto flex min-h-full w-full max-w-4xl flex-col items-center justify-center px-5 py-10 text-center">
        <div className="comp-agent-chat-onboarding__stage relative w-full">
          <div className="comp-agent-chat-onboarding__glow" aria-hidden="true" />
          <ul className="comp-agent-chat-onboarding__badges relative mx-auto grid w-fit grid-cols-2 gap-x-4 gap-y-6 @xs:grid-cols-4 @3xl:grid-cols-8" aria-label="Providers you can turn on">
            {PROVIDERS.map((p, i) => (
              <li key={p.icon} className="comp-agent-chat-onboarding__provider flex w-20 flex-col items-center gap-2.5">
                <span className="comp-agent-chat-onboarding__badge flex size-[4.5rem] items-center justify-center" style={{ "--i": i } as CSSProperties}>
                  <ProviderMark icon={p.icon} size={34} />
                </span>
                <span className="comp-agent-chat-onboarding__name w-full leading-tight opacity-80">{p.name}</span>
              </li>
            ))}
          </ul>
        </div>
        <h2 className="comp-agent-chat-onboarding__title relative mt-10 text-2xl font-semibold tracking-tight text-balance">Chat with the agents on this computer</h2>
        <p className="comp-agent-chat-onboarding__text relative mt-3 max-w-md text-pretty opacity-80">
          Turn on at least one provider to start. They run here, with the accounts you already use.
        </p>
        <Button size="lg" className="comp-agent-chat-onboarding__setup relative mt-7" onClick={onSetUp}>Set up providers</Button>
        {hint && (
          <p className="comp-agent-chat-onboarding__hint relative mt-3 opacity-80" role="status">Open Settings, then choose Providers.</p>
        )}
      </div>
    </div>
  );
}
