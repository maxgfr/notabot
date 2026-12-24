import { NotabotCheck } from "./element";

/** Registers `<notabot-check>` once. A no-op outside a browser (SSR). */
export function defineNotabot(tag = "notabot-check"): void {
  if (typeof customElements === "undefined" || customElements.get(tag)) return;
  customElements.define(
    tag,
    tag === "notabot-check" ? NotabotCheck : class extends NotabotCheck {},
  );
}

export interface MountOptions {
  /** Where to put the widget: an element, or a selector. Default: before the form's submit button. */
  target?: Element | string;
  /** Form whose submissions carry the token (a selector); the widget then sits inside it. */
  form?: string;
  attributes?: Record<string, string>;
}

/** Adds a `<notabot-check>` to the page and returns it. */
export function mountNotabot(options: MountOptions = {}): NotabotCheck {
  defineNotabot();
  const widget = document.createElement("notabot-check") as NotabotCheck;
  for (const [k, v] of Object.entries(options.attributes ?? {})) widget.setAttribute(k, v);
  if (options.form) widget.setAttribute("form", options.form);
  const target =
    typeof options.target === "string" ? document.querySelector(options.target) : options.target;
  const form = options.form ? document.querySelector(options.form) : null;
  const submit = form?.querySelector('[type="submit"], button:not([type])');
  if (target) target.append(widget);
  else if (submit) submit.before(widget);
  else if (form) form.append(widget);
  else document.body.append(widget);
  return widget;
}

/**
 * Holds back a form's submission until the widget says human: a submit before that runs the
 * check (or shows the slider) instead, and the form goes on by itself once the check passes. A
 * submit that goes through spends the token, so the widget checks again right after, for the
 * next one. The server must still check the token.
 */
export function guardForm(form: HTMLFormElement, widget: NotabotCheck): () => void {
  /** The submission held back, with the button that asked for it. */
  let held: { submitter: HTMLElement | null } | null = null;
  const onSubmit = (e: SubmitEvent) => {
    if (widget.state === "human") {
      held = null;
      // After every submit listener has read the form: a fetch() handler posts this token.
      setTimeout(() => widget.refresh(), 0);
      return;
    }
    e.preventDefault();
    held = { submitter: e.submitter };
    if (widget.state === "idle" || widget.state === "error") void widget.run();
  };
  const onVerdict = () => {
    const submitter = held?.submitter;
    const go = held !== null && widget.state === "human";
    held = null;
    if (!go) return;
    // The button may have left the form while the check ran. Without it the form would lose what
    // the button said, its own address or value ("save", "publish"): that one is asked again.
    const inForm = submitter && (submitter as HTMLButtonElement).form === form;
    if (submitter && !inForm && ["formaction", "name"].some((a) => submitter.hasAttribute(a)))
      return;
    form.requestSubmit(inForm ? submitter : null);
  };
  const onError = () => {
    held = null;
  };
  // Back to idle is a `reset()`: what was held goes with it, a later check must not send it.
  const onState = () => {
    if (widget.state === "idle") held = null;
  };
  const onReset = () => {
    held = null;
  };
  form.addEventListener("submit", onSubmit);
  form.addEventListener("reset", onReset);
  widget.addEventListener("notabot:verdict", onVerdict);
  widget.addEventListener("notabot:error", onError);
  widget.addEventListener("notabot:state", onState);
  return () => {
    form.removeEventListener("submit", onSubmit);
    form.removeEventListener("reset", onReset);
    widget.removeEventListener("notabot:verdict", onVerdict);
    widget.removeEventListener("notabot:error", onError);
    widget.removeEventListener("notabot:state", onState);
  };
}

export { NotabotCheck, type State, type VerdictDetail } from "./element";
export { MESSAGES, type Messages, registerMessages } from "./i18n";
