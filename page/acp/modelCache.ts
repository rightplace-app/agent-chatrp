import type { AppletStore } from "../folders.js";
import type { Transcript } from "./transcript.js";

/** The config option id used for a provider's ACP session models (session/set_model). */
export const ACP_MODEL_OPTION = "acp-session-model";

/** An ACP session config option of the `select` kind (session/new `configOptions`). */
export interface ConfigSelect { id: string; name: string; category?: string | null; currentValue?: string; options?: { value: string; name: string }[] }

export function selectOptions(transcript: Transcript | undefined): ConfigSelect[] {
  const selects = ((transcript?.configOptions ?? []) as ConfigSelect[]).filter((o) => Array.isArray(o.options) && o.options.length > 0);
  // A provider that lists its models through ACP's session model API (Gemini CLI) instead of a
  // model config option: show them the same way. A model config option wins when both come.
  const models = transcript?.models;
  if (!models || selects.some((o) => o.category === "model")) return selects;
  const modelSelect: ConfigSelect = {
    id: ACP_MODEL_OPTION, name: "Model", category: "model", currentValue: models.currentModelId ?? undefined,
    options: models.availableModels.map((m) => ({ value: m.modelId, name: m.name })),
  };
  return [modelSelect, ...selects];
}

/**
 * The models (and options such as reasoning) each provider listed last, kept in
 * `appcache.db` for the whole Applet on this computer. They show at once while
 * the provider starts; its own answer then replaces them.
 */

const keyOf = (provider: string) => `models:${provider}`;

export interface ModelCache {
  /** What is known now, without waiting. */
  get(provider: string): ConfigSelect[] | undefined;
  load(provider: string): Promise<ConfigSelect[] | undefined>;
  /**
   * A provider's own answer. `fresh`: from a new chat nobody chose a model in,
   * so its current values are what the provider starts with. False when nothing changed.
   */
  learn(provider: string, selects: readonly ConfigSelect[], fresh: boolean): boolean;
}

/** An option is the same one by its category, else by its id. */
const same = (a: ConfigSelect, b: ConfigSelect) => (a.category && b.category ? a.category === b.category : a.id === b.id);
const has = (option: ConfigSelect, value: string | undefined) => value !== undefined && !!option.options?.some((o) => o.value === value);

function readSelects(json: string | null | undefined): ConfigSelect[] | undefined {
  try {
    const saved: unknown = JSON.parse(json ?? "null");
    if (!Array.isArray(saved)) return undefined;
    const good = saved.filter((o): o is ConfigSelect => typeof o?.id === "string" && typeof o.name === "string" && Array.isArray(o.options)
      && o.options.every((x: { value?: unknown; name?: unknown } | null) => typeof x?.value === "string" && typeof x.name === "string"));
    return good.length ? good : undefined;
  } catch {
    return undefined;
  }
}

export function modelCache(store: AppletStore | undefined): ModelCache {
  const known = new Map<string, ConfigSelect[]>();
  const answered = new Set<string>();
  return {
    get: (provider) => known.get(provider),
    async load(provider) {
      if (known.has(provider) || !store) return known.get(provider);
      const saved = readSelects(await store.get({ scopeKey: keyOf(provider) }).catch(() => null));
      // The provider may have answered in the meantime.
      if (saved && !answered.has(provider)) known.set(provider, saved);
      return known.get(provider);
    },
    learn(provider, selects, fresh) {
      const before = known.get(provider) ?? [];
      const told = selects.filter((o) => o.category !== "mode" && o.options?.length).map((o): ConfigSelect => {
        const options = o.options!.map(({ value, name }) => ({ value, name }));
        const current = fresh ? o.currentValue : before.find((b) => same(b, o))?.currentValue;
        return { id: o.id, name: o.name, category: o.category ?? null, options, ...(has(o, current) ? { currentValue: current } : {}) };
      });
      if (!told.length) return false;
      // An answer without a model list says nothing about the models known before.
      const next = told.some((o) => o.category === "model") ? told : [...before.filter((b) => b.category === "model"), ...told];
      answered.add(provider);
      if (JSON.stringify(next) === JSON.stringify(before)) return false;
      known.set(provider, next);
      void store?.set({ scopeKey: keyOf(provider), valueJson: JSON.stringify(next) }).catch(() => {});
      return true;
    },
  };
}

/** A value the person chose before the provider could take it. `label` is the name shown. */
export interface OptionPick { option: ConfigSelect; value: string; label: string }

/** `picks` with one more; a later choice for the same option replaces the earlier one. */
export const withPick = (picks: readonly OptionPick[], pick: OptionPick): OptionPick[] => [...picks.filter((p) => !same(p.option, pick.option)), pick];

/** The provider's option a pick is for, once it has answered. */
export const optionFor = (selects: readonly ConfigSelect[], pick: OptionPick) => selects.find((o) => same(o, pick.option));

/**
 * The options to show. `live` is what the session has (for a saved chat also
 * from its journal), `cached` what the provider listed last. Until the
 * provider has answered the cached lists stand in for the missing ones; only a
 * new chat (`fresh`) takes the cached current values too, a saved chat has its own.
 */
export function shownSelects({ live, cached = [], answered, fresh, picks = [] }: {
  live: ConfigSelect[]; cached?: ConfigSelect[]; answered: boolean; fresh: boolean; picks?: readonly OptionPick[];
}): ConfigSelect[] {
  const missing = answered ? [] : cached.filter((c) => !live.some((o) => same(o, c)));
  const all = [...live, ...(fresh ? missing : missing.map(({ currentValue: _own, ...o }) => o))];
  if (!picks.length) return all;
  return all.map((o) => {
    const pick = picks.find((p) => same(p.option, o));
    return pick && has(o, pick.value) ? { ...o, currentValue: pick.value } : o;
  });
}
