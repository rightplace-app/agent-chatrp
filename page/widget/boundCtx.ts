import type { AppletCtx } from "@rightplace/applet-sdk/v2";

/**
 * The page's `ctx` as the page of `resourceId` would have it. RightPlace mounts
 * a global widget for no Resource; the person picks one, and the chat page
 * works in the widget unchanged. It names its Resource in every call itself
 * (`call` in AgentChatApp), so only what RightPlace ties to a tab is replaced:
 *
 * - View state is kept under keys of the chosen Resource, apart from the tab's:
 *   the widget and the tab each remember the chat that was open in them.
 * - The tab's title and requests to open a chat there are the tab's.
 * - RightPlace tells the whole page of a dropped file; only the chat that is shown takes it (`isShown`).
 */
export function boundCtx(ctx: AppletCtx, resourceId: string, projectId: string | undefined, isShown: () => boolean = () => true): AppletCtx {
  const own = (value: unknown): PropertyDescriptor => ({ value, enumerable: true });
  const { drops, viewState, workspaces } = ctx.sdk;
  const key = (name: string) => `widget:${resourceId}:${name}`;
  const sdk = Object.create(ctx.sdk, {
    ...(viewState && { viewState: own({
      get: (name: string) => viewState.get(key(name)),
      set: (name: string, value: unknown) => viewState.set(key(name), value),
      delete: (name: string) => viewState.delete(key(name)),
    }) }),
    ...(drops && { drops: own({ ...drops, on: (heard: Parameters<typeof drops.on>[0]) => drops.on((drop) => { if (isShown()) heard(drop); }) }) }),
    ...(workspaces && { workspaces: own(Object.create(workspaces, { updateTab: own(undefined), takeSeed: own(undefined) })) }),
  });
  return Object.create(ctx, { resourceId: own(resourceId), projectId: own(projectId), sdk: own(sdk) }) as AppletCtx;
}
