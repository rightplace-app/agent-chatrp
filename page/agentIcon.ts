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
