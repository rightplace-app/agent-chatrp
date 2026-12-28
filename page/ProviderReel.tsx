import { useEffect, useRef, useState } from "react";
import { ProviderMark } from "./providerMarks.js";

/**
 * The onboarding's providers where there is no room for a row of badges (the
 * widget). One place at a time the marks glide on through a badge in the
 * middle, nearly stop before the next one and drop into place; then the
 * badge's edge lights up and the provider's name appears (owner, 2026-12-28).
 */
const CELL = 72, GLIDE = 620, DROP = 90, SETTLE = 150, REST = 2200, START = 250, HIDDEN = 500;
const FADE = "linear-gradient(90deg, transparent, #000 calc(50% - 34px), #000 calc(50% + 34px), transparent)";

const STYLE = `
@property --ac-reel-turn { syntax: "<angle>"; initial-value: 0deg; inherits: false; }
@keyframes ac-reel-turn { to { --ac-reel-turn: 360deg; } }
.comp-agent-chat-reel__edge { opacity: 0; }
.comp-agent-chat-reel--lit .comp-agent-chat-reel__edge { opacity: 1; }
.comp-agent-chat-reel__edge::before, .comp-agent-chat-reel__edge::after {
  content: ""; position: absolute; inset: -1.5px; padding: 1.5px; border-radius: 19.5px;
  background: conic-gradient(from var(--ac-reel-turn), #22d3ee55 0deg, #a855f755 120deg, #22d3ee 235deg, var(--foreground) 300deg, #a855f7 345deg, #22d3ee55 360deg);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); mask-composite: exclude;
}
.comp-agent-chat-reel__edge::before { filter: blur(7px); padding: 4px; }
.comp-agent-chat-reel--lit .comp-agent-chat-reel__edge::before, .comp-agent-chat-reel--lit .comp-agent-chat-reel__edge::after { animation: ac-reel-turn 2.6s linear infinite; }
@media (prefers-reduced-motion: reduce) {
  .comp-agent-chat-reel--lit .comp-agent-chat-reel__edge::before, .comp-agent-chat-reel--lit .comp-agent-chat-reel__edge::after { animation: none; }
}
`;

export interface ReelProvider { icon: string; name: string }

export function ProviderReel({ providers, className = "" }: { providers: readonly ReelProvider[]; className?: string }) {
  const count = providers.length;
  const [at, setAt] = useState(0);
  const [lit, setLit] = useState(true);
  const strip = useRef<HTMLDivElement>(null);
  const badge = useRef<HTMLDivElement>(null);
  // Three rounds of marks, and the middle one is shown: both neighbours are always there.
  const x = (cell: number, more = 0) => `translateX(${-(count + cell) * CELL - more}px)`;

  useEffect(() => {
    const row = strip.current;
    if (!row?.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let live = true;
    let now = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const wait = (ms: number) => new Promise<void>((done) => { const timer = setTimeout(() => { timers.delete(timer); done(); }, ms); timers.add(timer); });
    void (async () => {
      await wait(START + REST);
      while (live) {
        // Nothing moves in a window nobody sees.
        if (document.hidden) { await wait(HIDDEN); continue; }
        setLit(false);
        const drop = row.animate([
          { transform: x(now), easing: "cubic-bezier(.45,.05,.25,1)" },
          { transform: x(now + 0.76), offset: GLIDE / (GLIDE + DROP), easing: "cubic-bezier(.6,0,1,.7)" },
          { transform: x(now + 1, 3) },
        ], { duration: GLIDE + DROP, fill: "forwards" });
        // Its own end, not a timer: on a busy computer it starts late, and the edge must not light up before the mark is there.
        await drop.finished.catch(() => {});
        if (!live) return;
        now = (now + 1) % count;
        row.style.transform = x(now);
        drop.cancel();
        row.animate([{ transform: x(now, 3) }, { transform: x(now) }], { duration: SETTLE, easing: "ease-out" });
        setAt(now);
        setLit(true);
        badge.current?.animate([{ transform: "scale(1)" }, { transform: "scale(.92)", offset: 0.3 }, { transform: "scale(1.04)", offset: 0.65 }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
        await wait(SETTLE + REST);
      }
    })();
    return () => { live = false; for (const timer of timers) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  return (
    <div className={`comp-agent-chat-reel w-full ${lit ? "comp-agent-chat-reel--lit" : ""} ${className}`} role="img" aria-label={`Providers you can turn on: ${providers.map((p) => p.name).join(", ")}`}>
      <style>{STYLE}</style>
      <div className="comp-agent-chat-reel__stage relative grid h-[92px] w-full place-items-center">
        <div ref={badge} className="comp-agent-chat-reel__badge absolute size-16">
          <div className="comp-agent-chat-reel__plate absolute inset-0 rounded-[18px] border border-foreground/15 bg-card shadow-lg" />
          <div className="comp-agent-chat-reel__edge pointer-events-none absolute inset-0 z-10" />
        </div>
        <div className="comp-agent-chat-reel__window absolute inset-0 overflow-hidden" style={{ WebkitMask: FADE, mask: FADE }}>
          <div ref={strip} className="comp-agent-chat-reel__strip absolute top-0 left-1/2 flex h-full items-center" style={{ marginLeft: -CELL / 2, transform: x(at) }}>
            {Array.from({ length: count * 3 }, (_, i) => (
              <span key={i} className="comp-agent-chat-reel__cell grid shrink-0 place-items-center" style={{ width: CELL }}><ProviderMark icon={providers[i % count]!.icon} size={30} /></span>
            ))}
          </div>
        </div>
      </div>
      <div className={`comp-agent-chat-reel__name mt-0.5 h-6 truncate ${lit ? "opacity-80" : "opacity-0"}`}>{providers[at]!.name}</div>
    </div>
  );
}
