import { LoaderCircle } from "lucide-react";

/**
 * The page's one spinner: a lucide icon turning on its own centre inside a
 * fixed square box, so neither the box nor flex layout can push it off-centre.
 */
export function Spinner({ size = 14, className = "" }: { size?: number; className?: string }) {
  return (
    <span className={`comp-agent-chat-spinner inline-flex shrink-0 items-center justify-center ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      <LoaderCircle size={size} strokeWidth={2.25} className="block origin-center animate-spin" />
    </span>
  );
}
