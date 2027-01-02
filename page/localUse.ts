import { createContext, useContext, useEffect, useState, type RefObject } from "react";

/** What `ctx.sdk.models.list()` tells of a model of this computer. */
export interface LocalModel {
  id: string;
  on: boolean;
  memoryBytes: number | null;
  /** Null in a first reading, absent in a RightPlace that does not tell it. */
  cpuPercent?: number | null;
}
export type ListLocalModels = () => Promise<{ models: LocalModel[] }>;

/** Reads the models of this computer; undefined in a RightPlace without `ctx.sdk.models`. */
export const LocalModels = createContext<ListLocalModels | undefined>(undefined);

/** The provider that answers with this computer's models only. */
const OWN_PROVIDER = "local-models";

/** The providers as a person chooses among them: Local Models last, the others as Core lists them. The first is where a first chat starts. */
export function inPickerOrder<T extends { id: string }>(agents: T[]): T[] {
  return [...agents.filter((a) => a.id !== OWN_PROVIDER), ...agents.filter((a) => a.id === OWN_PROVIDER)];
}
/** The name RightPlace gives this computer's models in another provider's settings (OpenCode, Hermes). */
const IN_OTHER_PROVIDERS = /(^|[/:])rightplace-local[/:]/;

/** Whether a chat's model runs on this computer: a provider's cloud model can have the same name. */
export function runsHere(provider: string | undefined, model: string | undefined): model is string {
  return !!model && (provider === OWN_PROVIDER || IN_OTHER_PROVIDERS.test(model));
}

/** The model of this computer that a provider calls `model`. */
export const localModel = (models: readonly LocalModel[], model: string): LocalModel | undefined =>
  models.find((m) => m.id === model) ?? models.find((m) => model.endsWith(`/${m.id}`) || model.endsWith(`:${m.id}`));

/** As in RightPlace's own Local models widget. */
export const cpuText = (percent: number) => (percent > 0 && percent < 1 ? "<1% CPU" : `${Math.round(percent)}% CPU`);
export function memoryText(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  return mb < 1000 ? `${Math.round(mb)} MB` : `${Number((mb / 1024).toFixed(1))} GB`;
}

/** What the model takes now, or that it takes nothing; null when nothing is known. */
export function takes(model: LocalModel | undefined, working: boolean): string | null {
  if (!model) return null;
  if (!model.on) return working ? "Starting…" : "Not running";
  const known = [model.cpuPercent == null ? null : cpuText(model.cpuPercent), model.memoryBytes === null ? null : memoryText(model.memoryBytes)];
  return known.filter(Boolean).join(" · ") || null;
}

const WORKING_MS = 2_000;
const IDLE_MS = 5_000;
/** After a refusal (the permission is off, or the page is open in a paired browser). */
const REFUSED_MS = 30_000;

/**
 * The processor and memory the chat's model takes of this computer, as text; null for a model that runs elsewhere.
 * It is read only while `seen` is on screen: every reading makes RightPlace look at the model's process.
 */
export function useLocalUse(provider: string | undefined, model: string | undefined, working: boolean, seen: RefObject<HTMLElement | null>): string | null {
  const list = useContext(LocalModels);
  const [models, setModels] = useState<readonly LocalModel[]>([]);
  const local = runsHere(provider, model);
  useEffect(() => {
    if (!list || !local) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      let next = working ? WORKING_MS : IDLE_MS;
      if (document.visibilityState === "visible" && (seen.current?.checkVisibility?.() ?? true)) {
        try {
          const read = await list();
          if (live) setModels(read.models);
        } catch {
          if (live) setModels([]);
          next = REFUSED_MS;
        }
      }
      if (live) timer = setTimeout(() => void look(), next);
    };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [list, local, working, seen]);
  return local ? takes(localModel(models, model), working) : null;
}
