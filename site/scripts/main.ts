import type { BehaviorFeatures } from "../../src/behavior/index";
import type { CheckResult } from "../../src/index";
import { classifyLocal } from "../../src/llm/local";
import { buildPrompt, type Features, SYSTEM_PROMPT, toFeatures } from "../../src/llm/prompt";
import { RULES, type ScoreResult, score, type Verdict, verdictOf } from "../../src/score/index";
import { collect } from "../../src/signals/index";
import type { NotabotSignals } from "../../src/signals/types";
import { identify, smartSignals } from "../../src/smart/index";
import { sharedTracker } from "../../src/widget/element";
import { defineNotabot, type NotabotCheck, type VerdictDetail } from "../../src/widget/index";
import { GROUPS, RULES_FR } from "./catalog";
import { copyText, el, lang, root, t, wireCopyButtons } from "./common";
import type { OfficerContext } from "./officer";
import { drawGuilloche, drawPortrait, fillPassport, stamp } from "./passport";
import { showPrompt } from "./prompt-view";
import { mountServerPanel } from "./server";
import { mountSimulator } from "./simulate";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let signals: NotabotSignals | null = null;
let rules: ScoreResult | null = null;
let result: CheckResult | null = null;
/** The score the last check settled on, the extra step included: what the officer's opinion joins. */
let checkBot: number | null = null;
/** What the passport is stamped with, and so what the report downloads. Null while unstamped. */
let settled: { verdict: Verdict | null; bot: number | null } | null = null;
// The same recording the widget scores, started on arrival.
const tracker = sharedTracker();

/**
 * What the officer is sent, and the behaviour it was read from: taken on arrival and at each check,
 * never in between, so that the prompt on the page stays the one a question sends.
 */
let features: Features | null = null;
let behavior: BehaviorFeatures | null = null;

function freeze(): void {
  if (!signals || !rules) return;
  behavior = result?.behavior ?? tracker.features();
  features = toFeatures(signals, rules, behavior);
  showPrompt(features);
  // What a model answered was about the prompt just replaced.
  $("answer").textContent = "—";
}

function renderLedger(s: NotabotSignals, r: ScoreResult | null): void {
  const ledger = $("ledger");
  const raised = new Set(r?.flags.map((f) => f.id) ?? []);
  $("papers-took").textContent = t("papers.took", { ms: s.durationMs });
  const groups = GROUPS.map((g) => {
    const section = el("section", { class: "ledger-group", "aria-labelledby": `g-${g.id}` });
    section.append(
      el("h3", { id: `g-${g.id}` }, g.title[lang]),
      el("p", { class: "ledger-intro" }, g.intro[lang]),
    );
    const table = el("table");
    const body = el("tbody");
    for (const f of g.fields) {
      let value = "—";
      try {
        value = f.value(s) || "—";
      } catch {}
      const row = el("tr", { "data-privacy": f.privacy });
      const name = el("th", { scope: "row" });
      name.append(
        el("span", { class: "field" }, f.label[lang]),
        el("span", { class: "reveals" }, f.reveals[lang]),
      );
      const cell = el("td", { class: "value" });
      cell.append(el("span", {}, value));
      // A reading that feeds a raised rule is marked where it is read, not only in the report.
      const hits = (f.rules ?? []).filter((id) => raised.has(id));
      if (hits.length) {
        row.dataset.raised = "true";
        cell.append(el("span", { class: "raised-by" }, hits.map((id) => `<${id}`).join(" ")));
      }
      const privacy = el("td", { class: "privacy" });
      privacy.append(el("span", { class: `level level-${f.privacy}` }, t(`privacy.${f.privacy}`)));
      row.append(name, cell, privacy);
      body.append(row);
    }
    table.append(body);
    section.append(table);
    return section;
  });
  ledger.replaceChildren(...groups);
}

/** The in-house smart signals: what commercial services sell, from the same readings. */
async function renderSmart(s: NotabotSignals): Promise<void> {
  const smart = smartSignals(s);
  const id = await identify(s);
  const yesNo = (v: boolean) => t(v ? "smart.yes" : "smart.no");
  const browserName = { brave: "Brave", "resist-fingerprinting": "resistFingerprinting" };
  const rows: [string, string][] = [
    [
      t("smart.visitorId"),
      t("smart.visitorIdValue", { id: id.visitorId, c: Math.round(id.confidence * 100) }),
    ],
    [
      t("smart.privacyBrowser"),
      smart.privacyBrowser
        ? smart.farbling
          ? t("smart.farbled", { name: browserName[smart.privacyBrowser] })
          : browserName[smart.privacyBrowser]
        : t("smart.none"),
    ],
    [
      t("smart.privateMode"),
      t(
        smart.privateMode === null
          ? "smart.unknown"
          : smart.privateMode
            ? "smart.likely"
            : "smart.unlikely",
      ),
    ],
    [t("smart.virtualMachine"), smart.virtualMachineEvidence ?? yesNo(smart.virtualMachine)],
    [
      t("smart.tampering"),
      smart.tampering.detected
        ? `${smart.tampering.lies + smart.tampering.realmMismatches}`
        : yesNo(false),
    ],
    [t("smart.server"), t("smart.serverValue")],
  ];
  $("smart-signals").replaceChildren(
    ...rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]),
  );
}

function renderReport(r: ScoreResult, bot: number): void {
  const tripped = new Map(r.flags.map((f) => [f.id, f]));
  $("report-total").textContent = r.flags.length
    ? t("report.total", { n: r.flags.length, total: RULES.length, p: Math.round(bot * 100) })
    : t("report.clean", { p: Math.round(bot * 100) });
  // Raised rules first, then the clear ones, each in the package's order.
  const ordered = [...RULES].sort((a, b) => Number(tripped.has(b.id)) - Number(tripped.has(a.id)));
  $("rules").replaceChildren(
    ...ordered.map((rule) => {
      const flag = tripped.get(rule.id);
      const li = el("li", { class: flag ? "raised" : "clear" });
      const head = el("p", { class: "rule-head" });
      head.append(
        el("code", {}, rule.id),
        el(
          "span",
          { class: "rule-state" },
          flag ? t("report.weight", { w: rule.weight }) : t("report.passed"),
        ),
      );
      li.append(
        head,
        el(
          "p",
          { class: "rule-explain" },
          lang === "fr" ? (RULES_FR[rule.id] ?? rule.explain) : rule.explain,
        ),
      );
      if (flag) li.append(el("p", { class: "rule-detail" }, flag.detail));
      return li;
    }),
  );
  if (features) {
    const local = classifyLocal(features);
    $("local-opinion").textContent = local.verdict.reasons.length
      ? t("report.local", {
          p: Math.round(local.bot * 100),
          reasons: local.verdict.reasons.join(", "),
        })
      : t("report.localNone");
  }
}

function press(kind: Verdict | "error", bot: number | null): void {
  settled = { verdict: kind === "error" ? null : kind, bot };
  stamp($("stamp-zone"), kind, t(`stamp.${kind}`), lang);
  $("passport").dataset.verdict = kind;
}

/** Stamps a verdict and fills in everything that repeats it. */
function settle(verdict: Verdict, bot: number): void {
  press(verdict, bot);
  if (signals) fillPassport(signals, t(`stamp.${verdict}`));
  if (rules) renderReport(rules, bot);
}

/** Takes a check's readings and its verdict as they stand. */
function adopt(checked: CheckResult, verdict: Verdict, bot: number): void {
  result = checked;
  signals = checked.signals;
  rules = checked.rules;
  checkBot = bot;
  freeze();
  renderLedger(signals, rules);
  settle(verdict, bot);
}

function onSteps(widget: NotabotCheck): void {
  const steps = [...$("checkpoints").querySelectorAll<HTMLLIElement>("li")];
  const order = ["signals", "rules", "pow", "model", "verify", "done"];
  const reached = new Set<string>();
  const mark = (step: string) => {
    reached.add(step);
    const at = order.indexOf(step);
    for (const li of steps) {
      const name = li.dataset.step ?? "";
      const i = order.indexOf(name);
      // A checkpoint the run skipped (no model configured) stays unlit.
      li.dataset.state = !reached.has(name) ? "" : i < at || step === "done" ? "done" : "now";
    }
  };
  widget.addEventListener("notabot:step", (e) =>
    mark((e as CustomEvent<{ step: string }>).detail.step),
  );
  widget.addEventListener("notabot:state", (e) => {
    const state = (e as CustomEvent<{ state: string }>).detail.state;
    if (state === "checking") {
      reached.clear();
      for (const li of steps) li.dataset.state = "";
      $("stamp-zone").replaceChildren();
      delete $("passport").dataset.verdict;
      settled = null;
      if (signals) fillPassport(signals, null);
    }
    if (state === "challenge" && widget.result) adopt(widget.result, "unsure", widget.result.bot);
    if (state === "error") press("error", null);
    $("force-slider").hidden = state !== "human";
  });
  widget.addEventListener("notabot:verdict", (e) => {
    const d = (e as CustomEvent<VerdictDetail>).detail;
    adopt(d.result, d.verdict, d.bot);
  });
}

/**
 * The officer's module, asked for only once the site answers: a browser remembers a module it could
 * not fetch, and refuses it from then on without asking again, until the page is reloaded.
 */
async function fetchOfficer(): Promise<typeof import("./officer")> {
  await fetch(`${root}cdn/recommended.json`, { method: "HEAD", cache: "no-store" });
  return import("./officer");
}

async function start(): Promise<void> {
  drawGuilloche($("guilloche") as unknown as SVGSVGElement);
  drawPortrait($<HTMLCanvasElement>("portrait"));
  wireCopyButtons();
  defineNotabot();
  const widget = $("check") as NotabotCheck;
  onSteps(widget);
  $("force-slider").addEventListener("click", () => widget.challenge());

  // The papers are read on arrival, the verdict waits for the visitor; the check reuses them.
  try {
    signals = await collect();
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const said = el("p", { class: "placeholder", role: "alert" }, t("status.error", { error }));
    $("ledger").replaceChildren(said);
    return;
  }
  widget.signals = signals;
  rules = score({ signals, behavior: null });
  fillPassport(signals, null);
  renderLedger(signals, rules);
  freeze();
  void renderSmart(signals);
  mountSimulator(() => signals);
  mountServerPanel(signals);

  $("copy-json").addEventListener("click", (e) => {
    if (signals)
      void copyText(
        JSON.stringify(signals, null, 2),
        e.currentTarget as HTMLButtonElement,
        t("papers.copied"),
      );
  });
  $("download-json").addEventListener("click", () => {
    if (signals) download("notabot-signals.json", signals);
  });

  $("download-report").addEventListener("click", () => {
    if (!signals) return;
    const f = features;
    // The stamp's verdict; before any, what the rules say on arrival.
    const final = settled ?? (rules ? { verdict: verdictOf(rules.bot), bot: rules.bot } : null);
    const answer = $("answer").textContent ?? "";
    download("notabot-report.json", {
      verdict: final?.verdict ?? null,
      bot: final?.bot ?? null,
      flags: rules?.flags ?? [],
      signed: result?.signed ?? false,
      features: f,
      prompt: f
        ? `system:
${SYSTEM_PROMPT}

user:
${buildPrompt(f)}`
        : null,
      answer: answer === "—" ? null : answer,
      localOpinion: f ? classifyLocal(f) : null,
      signals,
      behavior,
    });
  });

  const early = new Set<HTMLInputElement>();
  const officer: OfficerContext = {
    features: () => features,
    // Never the officer's own earlier blend: asking twice would count its opinion twice.
    checkBot: () => checkBot ?? rules?.bot ?? null,
    // The officer's blended verdict is the passport's: stamp, MRZ and report follow it.
    onVerdict: (bot) => settle(verdictOf(bot), bot),
    early,
  };
  // The AI stack and the provider catalog load when the visitor nears the officer, not before.
  const section = $("officer");
  const status = $("officer-status");
  let loading = false;
  let mounted = false;
  let failed = false;
  const load = () => {
    if (loading || mounted) return;
    loading = true;
    observer.disconnect();
    fetchOfficer().then(
      (m) => {
        mounted = true;
        if (failed) status.textContent = "";
        m.mountOfficer(officer);
      },
      () => {
        loading = false;
        failed = true;
        status.textContent = t("officer.loadFailed");
        status.dataset.kind = "bad";
      },
    );
  };
  window.addEventListener("online", () => {
    if (failed) load();
  });
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) load();
    },
    { rootMargin: "400px" },
  );
  observer.observe(section);
  section.addEventListener("focusin", load);
  $("test-model").addEventListener("click", load);
  const form = $("officer-form");
  form.addEventListener("change", (e) => {
    if (!mounted) early.add(e.target as HTMLInputElement);
  });
  // A submit before the module arrives must not reload the page.
  form.addEventListener("submit", (e) => {
    if (!mounted) e.preventDefault();
    load();
  });
}

function download(name: string, data: unknown): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

void start();
