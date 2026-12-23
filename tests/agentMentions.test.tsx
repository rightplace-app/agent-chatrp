// @vitest-environment jsdom
import { useRef } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgentTip, MentionsContext, MentionText } from "../page/AgentMentions";
import { AgentFace, LooksContext } from "../page/AgentCallCards";
import { agentMentions } from "../page/acp/calls";

afterEach(() => cleanup());

const kai = { resourceId: "r-kai", name: "Kai", role: "Reviews code", color: "#0d9488", providerName: "Antigravity" };
const long = { resourceId: "r-long", name: "Kai Lee", role: null, color: null };

it("says where each agent is named, quoted names and particles included", () => {
  const text = "@Kai가 보고 @\"Kai Lee\" 도, mail@Kai @Kaito";
  expect(agentMentions(text, [kai, long]).map(({ from, to, agent }) => [text.slice(from, to), agent.resourceId])).toEqual([
    ["@Kai", "r-kai"], ["@\"Kai Lee\"", "r-long"],
  ]);
});

function Area({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return <MentionsContext.Provider value={[kai]}><div ref={ref} data-testid="area"><p><MentionText text={text} /></p><AgentTip areaRef={ref} /></div></MentionsContext.Provider>;
}

it("marks a sent agent and shows what it is under the pointer", () => {
  Element.prototype.getClientRects = () => [new DOMRect(10, 10, 30, 16)] as unknown as DOMRectList;
  const { container } = render(<Area text="ask @Kai now" />);
  expect(container.querySelector("p")!.textContent).toBe("ask @Kai now");
  const mark = container.querySelector(".comp-agent-mention")!;
  expect(mark.textContent).toBe("@Kai");
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseMove(mark);
  expect(screen.getByRole("tooltip").textContent).toContain("Agent on Antigravity");
  fireEvent.mouseMove(screen.getByTestId("area"));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("draws an agent as it looks now: its portrait, else its colour, else what the chat kept", () => {
  const kept = { id: "r-kai", name: "Kai", color: "#7c3aed" };
  const face = (look?: { color: string | null; portrait: string | null }) => {
    cleanup();
    return render(<LooksContext.Provider value={new Map(look ? [["r-kai", look]] : [])}><AgentFace profile={kept} /></LooksContext.Provider>).container.querySelector<HTMLElement>(".comp-agent-face")!;
  };
  expect(face({ color: "#0d9488", portrait: "data:image/jpeg;base64,QUJD" }).getAttribute("src")).toBe("data:image/jpeg;base64,QUJD");
  expect(face({ color: "#0d9488", portrait: null }).style.background).toBe("rgb(13, 148, 136)");
  expect(face().style.background).toBe("rgb(124, 58, 237)");
});
