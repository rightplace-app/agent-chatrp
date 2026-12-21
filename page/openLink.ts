import type { AppletCtx } from "@rightplace/applet-sdk/v2";

/** RightPlace's own Browser Applet: its project tool opens the `{ url }` of its seed in a new browser tab. */
export const IN_APP_BROWSER = "@rightplace/browser";

/**
 * Opens a web address from the chat in RightPlace's browser, in a new tab
 * (`workspaces.openAppletTool`, scope `places:write`; the RSS Feed pattern).
 * A host without it, or a device without the Browser Applet (the call is
 * refused), opens it in the system's default browser. Other addresses are
 * ignored: nothing opens inside the page.
 */
export async function openWebLink(ctx: AppletCtx, url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  const openTool = ctx.sdk.workspaces?.openAppletTool;
  if (openTool) {
    try {
      await openTool({ appletId: IN_APP_BROWSER, seed: { url } });
      return;
    } catch (error) {
      console.warn("[agent-chat] in-app browser unavailable, using the default browser:", error);
    }
  }
  await ctx.sdk.openExternal?.(url)?.catch(() => {});
}
