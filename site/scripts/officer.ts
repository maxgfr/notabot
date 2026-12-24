// The AI officer: model settings through llm-connect (the visitor's key, a proxy, or Ollama), and
// the answer blended with the rules. Loaded when the visitor reaches the section, with the AI
// stack and the provider catalog behind it.
import {
  botProbabilityOf,
  classify,
  describeError,
  type Features,
  type LlmSettings,
  type LlmSettingsState,
  proxySettings,
  testConnection,
  visitorStore,
} from "../../src/llm/index";
import { blend, rulesDecided } from "../../src/score/index";
import { root, t } from "./common";

interface Recommended {
  provider: string;
  model: string;
  name: string;
}

type Mode = "key" | "proxy" | "local";

/** How long the visitor waits for an answer before the page gives up. */
const TIMEOUT_MS = 30_000;
/** The same for a connection test, which only lists the models: a visitor's own server is near. */
const TEST_TIMEOUT_MS = { provider: 10_000, endpoint: 5_000 };

export interface OfficerContext {
  /** The features the page shows (of the latest check, or of arrival), or null before any. */
  features(): Features | null;
  /** The score of the latest check, without the officer: every answer is blended with this one. */
  checkBot(): number | null;
  onVerdict(bot: number): void;
  /** Fields of the form changed before this module arrived. */
  early: ReadonlySet<HTMLInputElement>;
}

/** Where llm-connect keeps this page's settings: `<prefix>-llm-key` in the tab, `<prefix>-secrets`. */
const STORE_PREFIX = "notabot-site";

/** Drops the tab's copy of the key, which would outlive a reload. */
function dropTabCopy(): boolean {
  const name = `${STORE_PREFIX}-llm-key`;
  try {
    sessionStorage.removeItem(name);
    return sessionStorage.getItem(name) === null;
  } catch {
    return false;
  }
}

/**
 * Removes the remembered key from the device, and says whether it is gone: llm-connect removes it
 * too, but keeps quiet when the browser refuses.
 */
function dropDeviceCopy(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(`${STORE_PREFIX}-secrets`);
      // No database yet, so no key: leave none behind.
      request.onupgradeneeded = () => {
        request.transaction?.abort();
        resolve(true);
      };
      request.onerror = () => resolve(false);
      request.onsuccess = () => {
        const db = request.result;
        const done = (gone: boolean) => {
          db.close();
          resolve(gone);
        };
        try {
          const removal = db.transaction("kv", "readwrite");
          removal.objectStore("kv").delete("api-key");
          // On commit only: until then the browser can still take it back.
          removal.oncomplete = () => done(true);
          removal.onabort = () => done(false);
        } catch {
          done(false);
        }
      };
    } catch {
      resolve(false);
    }
  });
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The way in, the endpoints and their models, for the next visit. No key: llm-connect holds it. */
const CHOICES_KEY = "notabot-site-officer";
const CHOICE_FIELDS = ["endpoint", "proxy-model", "local-endpoint", "local-model"];

function keptChoices(): Record<string, unknown> {
  try {
    const kept = JSON.parse(localStorage.getItem(CHOICES_KEY) ?? "null");
    if (kept && typeof kept === "object" && !Array.isArray(kept)) return kept;
  } catch {}
  return {};
}

/** Keeps the field just changed, and leaves the others as another tab may have set them. */
function keepChoice(field: HTMLInputElement): void {
  const name = field.name === "mode" ? "mode" : field.id;
  if (name !== "mode" && !CHOICE_FIELDS.includes(name)) return;
  const choices = keptChoices();
  const value = field.value.trim();
  // An address that holds a password or a token (or that would be refused) is not kept.
  if (field.type === "url" && (!proxySettings(value) || value.includes("?"))) delete choices[name];
  else choices[name] = value;
  try {
    localStorage.setItem(CHOICES_KEY, JSON.stringify(choices));
  } catch {}
}

/** Puts them back, except where the visitor chose something before this module arrived. */
function restoreChoices(form: HTMLFormElement): void {
  const choices = keptChoices();
  for (const id of CHOICE_FIELDS) {
    const field = $<HTMLInputElement>(id);
    const kept = choices[id];
    if (typeof kept === "string" && field.value === field.defaultValue) field.value = kept;
  }
  const radios = [...form.querySelectorAll<HTMLInputElement>('input[name="mode"]')];
  const kept = radios.find((r) => r.value === choices.mode);
  if (kept && radios.find((r) => r.checked)?.defaultChecked) kept.checked = true;
}

export function mountOfficer(ctx: OfficerContext): void {
  const form = $<HTMLFormElement>("officer-form");
  const status = $("officer-status");
  const provider = $<HTMLSelectElement>("provider");
  const model = $<HTMLInputElement>("model");
  const modelList = $<HTMLDataListElement>("model-list");
  const apiKey = $<HTMLInputElement>("api-key");
  const remember = $<HTMLInputElement>("remember-key");
  const hint = $("recommended-hint");
  const cancel = $<HTMLButtonElement>("cancel-model");
  const store = visitorStore({
    catalogUrl: new URL(`${root}cdn/models.json`, location.href).href,
    storageKey: STORE_PREFIX,
    // The page says nothing leaves it: the list this site was published with is enough.
    live: false,
  });
  // The provider list earlier versions fetched from other hosts and kept.
  if ("caches" in window) caches.delete("notabot-site-catalog").catch(() => {});
  let running: AbortController | null = null;
  cancel.addEventListener("click", () =>
    running?.abort(new DOMException("cancelled", "AbortError")),
  );
  // A new check, or an extra step, changes the papers: an answer about the earlier ones would
  // stamp a verdict nobody reached.
  $("check").addEventListener("notabot:state", (e) => {
    const { state } = (e as CustomEvent<{ state: string }>).detail;
    if (state === "checking" || state === "challenge")
      running?.abort(new DOMException("cancelled", "AbortError"));
  });
  let recommended: Recommended[] = [];
  let mode: Mode = "key";
  let providersShown = -1;
  // The settings work for the page, but the browser refused to keep them (storage full, or
  // blocked): an origin shared with other sites can be filled by any of them.
  let notKept = false;
  /** The removal of the remembered key under way: the settings are not read in the middle of it. */
  let forgetting = Promise.resolve();
  const kept = (text: string) => (notKept ? `${text} ${t("officer.notKept")}` : text);

  const say = (text: string, kind: "" | "ok" | "bad" = "") => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  fetch(`${root}cdn/recommended.json`)
    .then((r) => (r.ok ? r.json() : []))
    .then((list: Recommended[]) => {
      recommended = list;
      render(store.getState());
    })
    .catch(() => {});

  /** The provider list did not load: said once, and asked for again when it may work. */
  let listFailed = false;
  const watchList = (list: LlmSettingsState["catalogStatus"]) => {
    const text = t("officer.listFailed");
    if (list === "error" && !listFailed) say(text, "bad");
    if (list === "ready" && status.textContent === text) say("");
    if (list === "error" || list === "ready") listFailed = list === "error";
  };
  window.addEventListener("online", () => store.retryCatalog());
  provider.addEventListener("focus", () => store.retryCatalog());

  function render(state: LlmSettingsState) {
    watchList(state.catalogStatus);
    const all = [...state.providers.recommended, ...state.providers.others];
    const current = state.draft.providerId;
    if (current && !all.some((p) => p.id === current))
      all.unshift({ id: current, name: current } as (typeof all)[number]);
    if (all.length !== providersShown) {
      providersShown = all.length;
      const options = all.map((p) => {
        const o = document.createElement("option");
        o.value = p.id;
        o.textContent = p.name;
        return o;
      });
      if (!options.length) {
        // No catalog yet (or none reachable): say so rather than show an empty list.
        const o = document.createElement("option");
        o.disabled = true;
        o.selected = true;
        o.textContent = t("officer.loadingProviders");
        options.push(o);
      }
      provider.replaceChildren(...options);
    }
    if (state.draft.providerId) provider.value = state.draft.providerId;
    if (document.activeElement !== model) model.value = state.draft.model;
    if (document.activeElement !== apiKey) apiKey.value = state.apiKey;
    remember.checked = state.draft.rememberKey;
    modelList.replaceChildren(
      ...state.models.slice(0, 300).map((m) => {
        const o = document.createElement("option");
        o.value = m.id;
        o.label = m.name;
        return o;
      }),
    );
    const picks = recommended.filter((r) => r.provider === state.draft.providerId);
    model.placeholder = picks[0]?.model ?? "";
    hint.textContent = picks.length
      ? t("officer.recommended", { list: picks.map((p) => p.model).join(", ") })
      : recommended.length
        ? t("officer.recommended", {
            list: recommended.map((p) => `${p.provider}/${p.model}`).join(", "),
          })
        : "";
  }

  // Earlier versions of this page left the key in the tab.
  dropTabCopy();
  store.subscribe(render);
  store.open();
  // Disabled until here: a key typed before its provider is shown could go to another one.
  store
    .load()
    .catch(() => {})
    .finally(() => {
      for (const field of [provider, model, apiKey, remember]) field.disabled = false;
    });

  // A key is for one provider: it must not follow the visitor to the next one.
  const keys = new Map<string, string>();
  provider.addEventListener("change", () => {
    keys.set(store.getState().draft.providerId, apiKey.value.trim());
    store.selectProvider(provider.value);
    store.setApiKey(keys.get(provider.value) ?? "");
    const pick = recommended.find((r) => r.provider === provider.value);
    if (pick) store.selectModel(pick.model);
    // Written here as well: drawing the form leaves the field that has the focus as it was, and
    // the next question would send what it shows.
    apiKey.value = store.getState().apiKey;
    model.value = store.getState().draft.model;
  });
  model.addEventListener("change", () => store.selectModel(model.value.trim()));
  apiKey.addEventListener("input", () => store.setApiKey(apiKey.value.trim()));

  // Every change of the draft draws the form again, this box included: the draft has to know.
  remember.addEventListener("change", () => {
    store.setRememberKey(remember.checked);
    // Unticked: the copy on this device goes now, not with the next question.
    if (!remember.checked) forgetting = forget();
  });

  /** Takes the key off this device. The page keeps it, and the provider and model stay chosen. */
  async function forget(): Promise<void> {
    const key = apiKey.value.trim();
    apiKey.disabled = true;
    await store.clear().catch(() => {});
    store.setApiKey(key);
    apiKey.value = key;
    if (store.getState().canSave) await store.save().catch(() => {});
    const gone = [dropTabCopy(), await dropDeviceCopy()].every(Boolean);
    apiKey.disabled = false;
    say(t(gone ? "officer.forgotten" : "officer.notForgotten"), gone ? "ok" : "bad");
  }

  const showMode = (value: string) => {
    mode = value as Mode;
    for (const panel of form.querySelectorAll<HTMLElement>(".mode-panel"))
      panel.hidden = panel.dataset.mode !== mode;
  };
  restoreChoices(form);
  for (const radio of form.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
    radio.addEventListener("change", () => {
      showMode(radio.value);
      say("");
    });
  }
  ctx.early.forEach(keepChoice);
  form.addEventListener("change", (e) => keepChoice(e.target as HTMLInputElement));
  // This module loads late: a choice made before it arrived still counts.
  showMode(form.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value ?? "key");

  async function settings(): Promise<LlmSettings | null> {
    notKept = false;
    if (mode === "proxy")
      return proxySettings(
        $<HTMLInputElement>("endpoint").value.trim(),
        $<HTMLInputElement>("proxy-model").value.trim() || "default",
      );
    if (mode === "local")
      return proxySettings(
        $<HTMLInputElement>("local-endpoint").value.trim(),
        $<HTMLInputElement>("local-model").value.trim() || "gemma3:4b",
      );
    await forgetting;
    store.selectModel(model.value.trim());
    store.setApiKey(apiKey.value.trim());
    if (!store.getState().canSave) return null;
    // Kept for the page only, unless the visitor asked to remember it.
    store.setRememberKey(remember.checked);
    const saved = await store.save();
    if (!remember.checked) dropTabCopy();
    notKept = saved.ok && !saved.persisted;
    return saved.ok ? store.settings() : null;
  }

  $<HTMLButtonElement>("test-model").addEventListener("click", async () => {
    const s = await settings();
    if (!s) return say(t("officer.needModel"), "bad");
    say(t("officer.testing"));
    const timeoutMs = TEST_TIMEOUT_MS[s.customEndpoint ? "endpoint" : "provider"];
    const result = await testConnection(s, { timeoutMs });
    if (result.ok) return say(kept(t("officer.ok")), "ok");
    if (result.reason === "timeout")
      return say(t("officer.timeout", { s: timeoutMs / 1000 }), "bad");
    if (result.reason === "cors") return say(t("officer.unreachable"), "bad");
    // What the server said, in its own words, when it said something.
    say(result.message ?? t("officer.failed", { status: result.status ?? result.reason }), "bad");
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const features = ctx.features();
    if (!features) return say(t("officer.needCheck"), "bad");
    const s = await settings();
    if (!s) return say(t("officer.needModel"), "bad");
    const name = s.customModel ?? s.model;
    say(t("officer.asking", { model: name }));
    const ask = $<HTMLButtonElement>("ask-model");
    ask.disabled = true;
    cancel.hidden = false;
    running = new AbortController();
    try {
      const result = await classify(s, features, {
        signal: running.signal,
        timeoutMs: TIMEOUT_MS,
      });
      $("answer").textContent = result.text || "—";
      if (!result.verdict) return say(t("officer.unreadable"), "bad");
      const rulesBot = ctx.checkBot() ?? 0;
      const bot = blend(rulesBot, botProbabilityOf(result.verdict));
      ctx.onVerdict(bot);
      const line = t("officer.verdict", {
        model: name,
        verdict: t(`stamp.${result.verdict.verdict}`),
        c: Math.round(result.verdict.confidence * 100),
        ms: result.ms,
        p: Math.round(bot * 100),
      });
      say(
        kept(
          rulesDecided(rulesBot)
            ? `${t("officer.skipped", { p: Math.round(rulesBot * 100) })} ${line}`
            : line,
        ),
        result.verdict.verdict === "bot" ? "bad" : "ok",
      );
    } catch (error) {
      const reason = running.signal.reason as DOMException | undefined;
      if (reason?.name === "AbortError") say(t("officer.cancelled"));
      else if (error instanceof DOMException && error.name === "TimeoutError")
        say(t("officer.timeout", { s: TIMEOUT_MS / 1000 }), "bad");
      else {
        const { code, message } = describeError(error, s.apiKey);
        say(code === "auth-or-network" ? t("officer.unreachable") : message, "bad");
      }
    } finally {
      ask.disabled = false;
      cancel.hidden = true;
      running = null;
    }
  });
}
