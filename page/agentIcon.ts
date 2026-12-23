import { useEffect, useState } from "react";
import type { AgentProfile } from "./acp/calls.js";

const SIZE = 32;
const drawn = new Map<string, string | null>();

/** An agent's face for a sidebar row: a small picture, or its colour where none can be drawn. */
export function agentIcon({ name, color }: Pick<AgentProfile, "name" | "color">): { iconImage?: string; dot?: string } {
  const letter = [...name.trim()][0]?.toUpperCase() ?? "?";
  const key = `${letter}${color}`;
  if (!drawn.has(key)) drawn.set(key, draw(letter, color));
  const image = drawn.get(key);
  return image ? { iconImage: image } : { dot: /^#[0-9a-f]{6}$/i.test(color) ? color : "#64748b" };
}

function draw(letter: string, color: string): string | null {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const pen = canvas.getContext("2d");
    if (!pen) return null;
    pen.fillStyle = color;
    pen.beginPath();
    pen.roundRect(0, 0, SIZE, SIZE, 9);
    pen.fill();
    pen.fillStyle = "#ffffff";
    pen.font = `600 ${SIZE * 0.62}px -apple-system, "Segoe UI", sans-serif`;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillText(letter, SIZE / 2, SIZE / 2 + 1);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** The portraits as small pictures for sidebar rows, by agent; each appears once it is decoded. */
export function usePortraitIcons(agents: readonly { resourceId: string; portrait?: string | null }[]): ReadonlyMap<string, string> {
  const [icons, setIcons] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    void Promise.all(agents.map(async ({ resourceId, portrait }) => {
      const icon = portrait ? await small(portrait) : null;
      return icon ? [[resourceId, icon] as const] : [];
    })).then((found) => { if (live) setIcons((prev) => (prev.size || found.some((f) => f.length) ? new Map(found.flat()) : prev)); });
    return () => { live = false; };
  }, [agents]);
  return icons;
}

async function small(portrait: string): Promise<string | null> {
  try {
    const picture = new Image();
    picture.src = portrait;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const pen = canvas.getContext("2d");
    if (!pen) return null;
    pen.beginPath();
    pen.roundRect(0, 0, SIZE, SIZE, 9);
    pen.clip();
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, 0, 0, SIZE, SIZE);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}
