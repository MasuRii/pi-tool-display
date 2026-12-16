import assert from "node:assert/strict";
import test from "node:test";
import { registerThinkingLabeling, type MarkdownTransformer } from "../src/thinking-label.ts";

async function createRenderer(ui: unknown) {
  let transform: MarkdownTransformer;
  let start: (event: unknown, ctx: unknown) => Promise<void> | void;
  registerThinkingLabeling({
    on(event: string, handler: typeof start) {
      if (event === "session_start") {
        start = handler;
      }
    },
    registerMarkdownTransformer(transformer: MarkdownTransformer) {
      transform = transformer;
    },
  } as never);
  await start({}, { hasUI: true, ui });
  return (markdown: string) => transform(markdown, { messageType: "assistant-thinking" });
}

const ansiTheme = {
  fg: (_color: string, text: string) => `\x1b[38;2;100;200;255m${text}\x1b[39m`,
};

test("empty or already labeled Markdown is returned byte for byte", async () => {
  const render = await createRenderer({ theme: ansiTheme });
  for (const markdown of [
    "",
    " \t\r\n ",
    "\x1b[31m \x1b[0m",
    "Thinking:",
    "thinking:literal prefix  ",
    " \n\tThInKiNg:  Thinking: repeated\n",
    "\x1b[1m\x1b[32mTHINKING:\x1b[0m \x1b[90mlegacy body\x1b[39m",
    "\x1b[36mThinking\x1b[39m: preserve split styling",
    "\n\x1b[38;2;10;20;30m  Thinking: \x1b[39m\n\nbody",
  ]) {
    assert.equal(render(markdown), markdown);
  }
});

test("only a leading label suppresses decoration, even on repeated renders", async () => {
  const render = await createRenderer({ theme: ansiTheme });
  for (const markdown of [
    "Thinking about it",
    "思考: one\n\nThinking: two",
    "```\nThinking: inside an open fence",
    "  \x1b[32mkeep this color\x1b[0m\r\n",
  ]) {
    const labeled = render(markdown);
    assert.equal(labeled, `\x1b[38;2;100;200;255mThinking:\x1b[39m\n\n${markdown}`);
    assert.equal(render(labeled), labeled);
  }
});

test("the current UI theme is read again for each render", async () => {
  const ui = { theme: ansiTheme };
  const render = await createRenderer(ui);
  assert.equal(render("body"), "\x1b[38;2;100;200;255mThinking:\x1b[39m\n\nbody");
  ui.theme = { fg: (_color, text) => `\x1b[34m${text}\x1b[39m` };
  assert.equal(render("body"), "\x1b[34mThinking:\x1b[39m\n\nbody");
});

test("a missing or failing theme leaves Markdown unchanged", async () => {
  const markdown = "  preserve this\n";
  for (const ui of [
    undefined,
    {},
    { theme: {} },
    { get theme() { throw new Error("theme not ready"); } },
    { theme: { fg() { throw new Error("accent unavailable"); } } },
  ]) {
    const render = await createRenderer(ui);
    assert.equal(render(markdown), markdown);
  }
});
