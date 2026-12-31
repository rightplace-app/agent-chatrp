import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import AgentChatApp from "./AgentChatApp.js";
import AppearanceSettings from "./AppearanceSettings.js";
import ToolSettings from "./ToolSettings.js";
import { ChatWidget, WIDGET_PATH } from "./widget/ChatWidget.js";

export interface MountReturn {
  unmount: () => void;
}

interface MountCtxLike extends AppletCtx {
  tabPath?: string;
}

export function mount(container: HTMLElement, ctx: MountCtxLike): MountReturn {
  // Host-managed tabs: the host's own section draws them.
  if (ctx.tabPath === "settings" || ctx.tabPath === "agent" || ctx.tabPath === "automate") {
    return { unmount: () => {} };
  }
  const root = createRoot(container);
  root.render(createElement(ctx.tabPath === "appearance" ? AppearanceSettings : ctx.tabPath === "tools" ? ToolSettings : ctx.tabPath === WIDGET_PATH ? ChatWidget : AgentChatApp, { ctx }));
  return { unmount: () => root.unmount() };
}
