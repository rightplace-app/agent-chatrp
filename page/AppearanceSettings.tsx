import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Input, Label, SegmentedToggle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SettingsPanel, SettingsRow, SettingsSection } from "@rightplace/ui";
import { APP_TEXT_SIZE, chatStyle, DEFAULT_APPEARANCE, fontName, hasFont, installedFonts, TEXT_SIZE, useAppearance, type Appearance, type ChatWidth } from "./appearance.js";

const SAVE_PAUSE_MS = 150;
const WIDTH_LABELS: { value: ChatWidth; label: string }[] = [
  { value: "narrow", label: "Narrow" }, { value: "medium", label: "Medium" }, { value: "wide", label: "Wide" }, { value: "full", label: "Full" },
];

/** Settings > Appearance of an Agent Chat Resource (applet.json `tabs`). */
export default function AppearanceSettings({ ctx }: { ctx: AppletCtx }) {
  const [saved, save, loaded] = useAppearance(ctx);
  // What the person set and is not saved yet. Shown until its save is done, so
  // the notice of an earlier save does not move a slider that is being dragged.
  const [edited, setEdited] = useState<Appearance | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef<Appearance | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const writes = useRef(Promise.resolve());
  const value = edited ?? saved;

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    writes.current = writes.current.then(() => save(next)).then(() => setFailed(false), () => setFailed(true))
      .then(() => setEdited((current) => (current === next ? null : current)));
  }, [save]);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);

  const change = (part: Partial<Appearance>) => {
    const next = { ...value, ...part };
    pending.current = next;
    setEdited(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flushRef.current(), SAVE_PAUSE_MS);
  };
  const isDefault = (Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]).every((key) => value[key] === DEFAULT_APPEARANCE[key]);

  return (
    <SettingsPanel className="comp-agent-chat-appearance" title="Appearance" description="For every Agent Chat on this device. Colors and dark mode follow RightPlace.">
      <Preview value={value} />
      <SettingsSection title="Chat" headerRight={
        <Button variant="ghost" size="sm" className="comp-agent-chat-appearance__reset" disabled={!loaded || isDefault} onClick={() => change(DEFAULT_APPEARANCE)}>Reset</Button>
      }>
        <SettingsRow className="comp-agent-chat-appearance__row flex-wrap" label={<Label htmlFor="agent-chat-text-size">Text size</Label>}>
          <input id="agent-chat-text-size" className="comp-agent-chat-appearance__size w-36 min-w-0" type="range" disabled={!loaded}
            min={TEXT_SIZE.min} max={TEXT_SIZE.max} step={TEXT_SIZE.step} value={value.textSize}
            onChange={(event) => change({ textSize: Number(event.currentTarget.value) })} />
          <span className="comp-agent-chat-appearance__size-value min-w-12 text-right tabular-nums">{value.textSize}%</span>
        </SettingsRow>
        <SettingsRow className="comp-agent-chat-appearance__row flex-wrap" label="Width">
          <SegmentedToggle<ChatWidth> aria-label="Width" className="comp-agent-chat-appearance__width" size="md" value={value.width} options={WIDTH_LABELS}
            onChange={(width) => { if (loaded) change({ width }); }} />
        </SettingsRow>
        <FontRow kind="text" label="Font" value={value.font} disabled={!loaded} onChange={(font) => change({ font })} />
        <FontRow kind="code" label="Code font" value={value.codeFont} disabled={!loaded} onChange={(codeFont) => change({ codeFont })} last />
      </SettingsSection>
      {failed && <p className="comp-agent-chat-appearance__error text-destructive" role="alert">The change could not be saved.</p>}
    </SettingsPanel>
  );
}

function Preview({ value }: { value: Appearance }) {
  return (
    <div className="comp-agent-chat-appearance__preview mb-6" style={APP_TEXT_SIZE} aria-hidden="true">
      <div className="comp-agent-chat-appearance__sample space-y-3 overflow-hidden rounded-xl border border-border p-4 wrap-anywhere" style={chatStyle(value)}>
        <div className="flex justify-end"><span className="max-w-[80%] rounded-2xl bg-foreground/5 px-3.5 py-2">Which file sets the page title?</span></div>
        <p className="leading-relaxed">The title is set in index.html. I can change it for you.</p>
      </div>
    </div>
  );
}

const DEFAULT = "default", OTHER = "other";

/** A font: the default, one of the well-known fonts this device has, or a name typed in. */
function FontRow({ kind, label, value, disabled, onChange, last }: {
  kind: "text" | "code"; label: string; value: string; disabled: boolean; onChange: (font: string) => void; last?: boolean;
}) {
  const fonts = useMemo(() => installedFonts(kind), [kind]);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const other = typing || (value !== "" && !fonts.includes(value));
  const text = draft ?? value;
  const missing = useMemo(() => other && value !== "" && hasFont(value) === false, [other, value]);
  const pick = (choice: string) => {
    setDraft(null);
    setTyping(choice === OTHER);
    if (choice !== OTHER) onChange(choice === DEFAULT ? "" : choice);
  };
  return (
    <SettingsRow className="comp-agent-chat-appearance__row flex-wrap" label={label} last={last}
      description={missing ? "This font is not on this device, so the default is shown." : undefined}>
      {other && (
        <Input className="comp-agent-chat-appearance__font-name h-8 w-44" value={text} disabled={disabled} maxLength={80} placeholder="Font name" aria-label={`${label} name`} autoFocus={typing}
          onChange={(event) => { setDraft(event.target.value); onChange(fontName(event.target.value)); }} onBlur={() => setDraft(null)} />
      )}
      <Select value={other ? OTHER : value || DEFAULT} onValueChange={pick} disabled={disabled}>
        <SelectTrigger className="comp-agent-chat-appearance__font h-8 w-48" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT}>Default</SelectItem>
          {fonts.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
          <SelectItem value={OTHER}>Other…</SelectItem>
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}
