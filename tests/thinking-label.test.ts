import assert from "node:assert/strict";
import test from "node:test";
import { registerThinkingLabeling, type MarkdownTransformer } from "../src/thinking-label.ts";

type CapturedHandler = (event: unknown, ctx: unknown) => Promise<void> | void;

function captureRegistration() {
  const handlers = new Map<string, CapturedHandler>();
  const transformers: MarkdownTransformer[] = [];
  const api = {
    on(event: string, handler: CapturedHandler) {
      handlers.set(event, handler);
    },
    registerMarkdownTransformer(transformer: MarkdownTransformer, ...options: unknown[]) {
      assert.deepEqual(options, [], "hosts with the original hook need no options");
      transformers.push(transformer);
    },
  };
  registerThinkingLabeling(api as never);
  assert.equal(transformers.length, 1);
  const start = handlers.get("session_start");
  assert.ok(start);
  return { handlers, start, transform: transformers[0] };
}

const ui = {
  theme: { fg: (color: string, text: string) => `[${color}]${text}` },
};

test("hosts without Markdown transformers keep native thinking and register no hooks", () => {
  const events: string[] = [];
  registerThinkingLabeling({ on: (event: string) => events.push(event) } as never);
  assert.deepEqual(events, []);
});

test("thinking labels use only session lifecycle events and the display transformer", async () => {
  const { handlers, start, transform } = captureRegistration();
  assert.deepEqual([...handlers.keys()].sort(), ["session_shutdown", "session_start"]);

  const context = { messageType: "assistant-thinking" };
  const markdown = "  # Options\n\n- first\n- second  \n";
  assert.equal(transform(markdown, context), markdown, "before session start");
  await start({}, { hasUI: false, ui });
  assert.equal(transform(markdown, context), markdown, "without a UI");
  await start({}, { hasUI: true, ui });
  assert.equal(transform(markdown, context), `[accent]Thinking:\n\n${markdown}`);
});

test("only assistant thinking receives a label", async () => {
  const { start, transform } = captureRegistration();
  await start({}, { hasUI: true, ui });
  const markdown = "  keep this Markdown\n";
  for (const messageType of ["user", "assistant", "custom", "summary", "changelog"]) {
    assert.equal(transform(markdown, { messageType }), markdown, messageType);
  }
});

test("the label composes with another extension's Markdown transformer in either order", async () => {
  const { start, transform } = captureRegistration();
  await start({}, { hasUI: true, ui });
  const expand: MarkdownTransformer = (markdown) => markdown.replace(":check:", "✓");
  const context = { messageType: "assistant-thinking", isStreaming: true };
  for (const chain of [[expand, transform], [transform, expand]]) {
    const result = chain.reduce((markdown, apply) => apply(markdown, context), ":check: partial");
    assert.equal(result, "[accent]Thinking:\n\n✓ partial");
  }
});
