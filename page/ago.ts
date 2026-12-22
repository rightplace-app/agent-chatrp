import { useEffect, useState } from "react";

/** Short time since `at`: "now", "5m", "3h", "2d", then the date. */
export function ago(at: number | undefined): string | undefined {
  if (!at) return undefined;
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "just now", "5m ago", "3h ago", "2d ago", then the date; keeps up while shown. */
export function useAgo(at: number): string {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const short = ago(at) ?? "";
  return short === "now" ? "just now" : /^\d+[mhd]$/.test(short) ? `${short} ago` : short;
}
