/**
 * How the chat looks: text size, fonts and width. One value for every Agent
 * Chat Resource on this device, set in the Resource's Settings > Appearance
 * (AppearanceSettings) and followed live by every open chat. Theme, dark mode
 * and the app's own text size stay RightPlace's.
 */
import { createContext, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useSharedSetting, type AppletCtx } from "@rightplace/applet-sdk/v2";

export const WIDTHS = { narrow: "42rem", medium: "56rem", wide: "72rem", full: "100%" } as const;
export type ChatWidth = keyof typeof WIDTHS;

export interface Appearance {
  /** Percent of RightPlace's own text size (Settings > Display). */
  textSize: number;
  /** A font family on this device; "" is RightPlace's font. */
  font: string;
  /** The font of opened code; "" is the code editor's own. */
  codeFont: string;
  width: ChatWidth;
}

export const TEXT_SIZE = { min: 80, max: 160, step: 5 } as const;
export const DEFAULT_APPEARANCE: Appearance = { textSize: 120, font: "", codeFont: "", width: "medium" };

/** A family name safe inside a quoted CSS string. */
export function fontName(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/["'\\;{}<>\n\r]/g, "").trim().slice(0, 80) : "";
}

export function parseAppearance(raw: unknown): Appearance {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const size = typeof v.textSize === "number" && Number.isFinite(v.textSize) ? v.textSize : DEFAULT_APPEARANCE.textSize;
  return {
    textSize: Math.max(TEXT_SIZE.min, Math.min(TEXT_SIZE.max, Math.round(size / TEXT_SIZE.step) * TEXT_SIZE.step)),
    font: fontName(v.font),
    codeFont: fontName(v.codeFont),
    width: typeof v.width === "string" && Object.hasOwn(WIDTHS, v.width) ? (v.width as ChatWidth) : DEFAULT_APPEARANCE.width,
  };
}

export function useAppearance(ctx: AppletCtx) {
  // Without a resourceId the setting is the Applet's own, not one Resource's.
  const wide = useMemo(() => ({ sdk: ctx.sdk }), [ctx]);
  return useSharedSetting<Appearance>(wide, {
    appletId: "@rightplace/agent-chat", name: "appearance", fallback: DEFAULT_APPEARANCE, parse: parseAppearance,
  });
}

/** For the elements inside the chat that cannot take their font from CSS (the code editor). */
export const AppearanceContext = createContext<Appearance>(DEFAULT_APPEARANCE);

/**
 * The app's text size under another name, on an element around the chat: the
 * chat gives `--rp-text-size` a new value, and a variable cannot refer to itself.
 */
export const APP_TEXT_SIZE = { "--agent-chat-app-text-size": "var(--rp-text-size, 13px)" } as CSSProperties;

/** Text sizes (`text-*`, headings, plain text) follow `--rp-text-size`, so this sizes everything inside. */
export function chatStyle({ textSize, font, width }: Appearance): CSSProperties {
  return {
    "--rp-text-size": `calc(var(--agent-chat-app-text-size) * ${textSize / 100})`,
    "--agent-chat-width": WIDTHS[width],
    fontSize: "var(--rp-text-size)",
    lineHeight: 1.6,
    ...(font ? { fontFamily: `"${font}", system-ui, sans-serif` } : {}),
  } as CSSProperties;
}

/** RightPlace's own text size in pixels, followed live. */
export function useAppTextSize(): number {
  const read = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--rp-text-size")) || 13;
  const [size, setSize] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setSize(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  return size;
}

const FONTS = ["Apple SD Gothic Neo", "Arial", "Avenir Next", "Georgia", "Helvetica Neue", "Inter", "Malgun Gothic", "Noto Sans", "Noto Sans KR", "Pretendard", "Segoe UI", "Times New Roman", "Ubuntu", "Verdana"];
const CODE_FONTS = ["Cascadia Code", "Consolas", "Courier New", "D2Coding", "DejaVu Sans Mono", "Fira Code", "JetBrains Mono", "Menlo", "Monaco", "SF Mono", "Ubuntu Mono"];

/** Whether this device draws text in `name`: its widths differ from a fallback's. Null when that cannot be measured. */
export function hasFont(name: string): boolean | null {
  const pen = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!pen) return null;
  const width = (family: string) => { pen.font = `72px ${family}`; return pen.measureText("mmmmmlliWQ@가나다0123").width; };
  return ["monospace", "serif", "sans-serif"].some((fallback) => width(`"${fontName(name)}", ${fallback}`) !== width(fallback));
}

export const installedFonts = (kind: "text" | "code"): string[] => (kind === "text" ? FONTS : CODE_FONTS).filter((name) => hasFont(name) !== false);
