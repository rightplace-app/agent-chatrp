// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PermissionCard } from "../page/PermissionCard";

describe("PermissionCard", () => {
  it("shows the request and answers with the chosen option", () => {
    const onAnswer = vi.fn();
    const label = "Yes, and don't ask again for rprp agent * and rprp execute * commands";
    render(<PermissionCard title="Run rprp agent list" options={[{ optionId: "a", name: label, kind: "allow_always" }, { optionId: "r", name: "No", kind: "reject_once" }]} onAnswer={onAnswer} />);
    expect(screen.getByText("Run rprp agent list")).toBeTruthy();
    const button = screen.getByText(label);
    expect(button.className).toContain("whitespace-normal");
    fireEvent.click(button);
    expect(onAnswer).toHaveBeenCalledWith("a");
  });
});
