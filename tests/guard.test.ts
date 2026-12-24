import { describe, expect, test } from "bun:test";
import { guardForm, type NotabotCheck, type State } from "../src/widget/index";

/** A form and a widget as far as `guardForm` looks at them: events, a state, a submit. */
function setup() {
  const sent: (object | null)[] = [];
  const form = Object.assign(new EventTarget(), {
    requestSubmit(submitter: object | null) {
      submit(submitter);
    },
  });
  const button = { form };
  const submit = (submitter: object | null) => {
    const event = Object.assign(new Event("submit", { cancelable: true }), { submitter });
    if (form.dispatchEvent(event)) sent.push(submitter);
  };
  const widget = Object.assign(new EventTarget(), {
    state: "idle" as State,
    runs: 0,
    async run() {
      widget.runs++;
      widget.state = "checking";
    },
    refresh() {},
  });
  const settle = (state: State, event = "notabot:verdict") => {
    widget.state = state;
    widget.dispatchEvent(new Event(event));
  };
  const release = guardForm(form as unknown as HTMLFormElement, widget as unknown as NotabotCheck);
  return { sent, form, button, submit, widget, settle, release };
}

describe("guardForm", () => {
  test("a held submission goes through once the check passes, with its button", () => {
    const { sent, button, submit, widget, settle } = setup();
    submit(button);
    expect(sent).toEqual([]);
    expect(widget.runs).toBe(1);
    settle("human");
    expect(sent).toEqual([button]);
    // The check that follows a submission sends nothing.
    settle("human");
    expect(sent).toHaveLength(1);
  });

  test("a bot, a failed check or a check nobody submitted for sends nothing", () => {
    const { sent, button, submit, settle } = setup();
    settle("human");
    expect(sent).toEqual([]);
    settle("idle", "notabot:other");
    submit(button);
    settle("bot");
    settle("human");
    expect(sent).toEqual([]);
    settle("idle", "notabot:other");
    submit(button);
    settle("error", "notabot:error");
    settle("human");
    expect(sent).toEqual([]);
  });

  test("a submission held before the widget was reset is not sent by a later check", () => {
    const { sent, button, submit, settle } = setup();
    submit(button);
    // The page called `widget.reset()`: a dialog closed, a form abandoned.
    settle("idle", "notabot:state");
    settle("human");
    expect(sent).toEqual([]);
  });

  test("a form reset while the check ran is not sent", () => {
    const { sent, form, button, submit, settle } = setup();
    submit(button);
    form.dispatchEvent(new Event("reset"));
    settle("human");
    expect(sent).toEqual([]);
  });

  test("a button that left takes its own destination with it: the form does not go elsewhere", () => {
    const gone = (attributes: Record<string, string>) => ({
      form: null,
      hasAttribute: (name: string) => name in attributes,
    });
    for (const attributes of [{ formaction: "/draft" }, { name: "action", value: "draft" }]) {
      const { sent, submit, settle } = setup();
      submit(gone(attributes));
      settle("human");
      expect(sent).toEqual([]);
    }
    // A plain one replaced by a spinner said nothing of its own.
    const { sent, submit, settle } = setup();
    submit(gone({ class: "send" }));
    settle("human");
    expect(sent).toEqual([null]);
  });
});
