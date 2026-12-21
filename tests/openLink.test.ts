import { describe, expect, it, vi } from "vitest";
import { openWebLink } from "../page/openLink";

describe("openWebLink", () => {
  it("opens a web address in RightPlace's browser, else in the default browser", async () => {
    const openAppletTool = vi.fn().mockResolvedValue(undefined);
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const ctx = { sdk: { workspaces: { openAppletTool }, openExternal } } as never;
    await openWebLink(ctx, "https://cdn2.thecatapi.com/images/1u4.jpg");
    expect(openAppletTool).toHaveBeenCalledWith({ appletId: "@rightplace/browser", seed: { url: "https://cdn2.thecatapi.com/images/1u4.jpg" } });
    expect(openExternal).not.toHaveBeenCalled();
    openAppletTool.mockRejectedValueOnce(new Error("refused"));
    await openWebLink(ctx, "https://example.com");
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
    await openWebLink(ctx, "javascript:alert(1)");
    expect(openAppletTool).toHaveBeenCalledTimes(2);
  });
});
