import { useCallback, useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { SettingsPanel, SettingsRow, SettingsSection, Switch } from "@rightplace/ui";

interface ToolServer { id: string; name: string; builtIn: boolean; on: boolean }

/** Settings > Tools of an Agent Chat Resource (applet.json `tabs`): the MCP servers its chats get. */
export default function ToolSettings({ ctx }: { ctx: AppletCtx }) {
  const [servers, setServers] = useState<ToolServer[] | null>(null);
  const [failed, setFailed] = useState<"read" | "save" | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const call = useCallback(async (method: "listToolServers" | "setToolServer", params: Record<string, unknown>) => {
    const answer = (await ctx.methods[`@rightplace/agent-chat.${method}`]({ resourceId: ctx.resourceId, ...params })) as { servers: ToolServer[] };
    setServers(answer.servers);
  }, [ctx]);
  useEffect(() => {
    const read = () => { if (document.visibilityState === "visible") void call("listToolServers", {}).then(() => setFailed((now) => (now === "read" ? null : now)), () => setFailed("read")); };
    read();
    // Settings > Providers may have changed the list meanwhile.
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [call]);

  const turn = async (server: ToolServer, on: boolean) => {
    setSaving(server.id);
    try { await call("setToolServer", { id: server.id, on }); setFailed(null); } catch { setFailed("save"); } finally { setSaving(null); }
  };

  return (
    <SettingsPanel className="comp-agent-chat-tools" title="Tools" description="What the chats here can use. A chat that is running keeps what it started with.">
      <SettingsSection title="MCP servers">
        {servers?.map((server, index) => (
          <SettingsRow key={server.id} className="comp-agent-chat-tools__row" label={server.name} last={index === servers.length - 1}
            description={server.builtIn ? "Lets a chat work with your projects and Applets." : undefined}>
            <Switch className="comp-agent-chat-tools__switch" aria-label={server.name} checked={server.on} disabled={saving !== null} onCheckedChange={(on) => void turn(server, on)} />
          </SettingsRow>
        ))}
        {!servers && !failed && <div className="comp-agent-chat-tools__loading h-12 animate-pulse rounded-md bg-foreground/5" role="status" aria-label="Loading tools" />}
      </SettingsSection>
      <p className="comp-agent-chat-tools__more text-muted-foreground">Add other MCP servers in Settings &gt; Providers.</p>
      {failed && <p className="comp-agent-chat-tools__error text-destructive" role="alert">{failed === "read" ? "The list could not be read." : "The change could not be saved."}</p>}
    </SettingsPanel>
  );
}
