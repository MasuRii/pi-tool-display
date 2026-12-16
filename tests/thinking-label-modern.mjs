// Run separately from the locked suite (see README). Pi loads the actual extension entry point.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters as visible } from "node:util";

assert.ok(process.env.PI_MODERN, "Set PI_MODERN to the separate Pi 1.10.0 node_modules directory");
const cwd = mkdtempSync(join(tmpdir(), "pi-thinking-"));
after(() => rmSync(cwd, { recursive: true, force: true }));
const agentDir = join(cwd, "agent");
Object.assign(process.env, {
  HOME: cwd, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1",
  // Exercise native ANSI styling even when the test runner has no terminal.
  FORCE_COLOR: "3", COLORTERM: "truecolor",
});

const load = (name) => import(pathToFileURL(join(process.env.PI_MODERN, "@earendil-works", name, "dist/index.js")));
const pi = await load("pi-coding-agent");
const ai = await load("pi-ai");
assert.equal(pi.VERSION, "1.10.0");
assert.equal(ai.PI_AI_VERSION, pi.VERSION);
const { AssistantMessageComponent, SessionManager } = pi;
const { fauxAssistantMessage: assistant, fauxThinking: thinking, fauxText: text } = ai;

async function openSession(t, { extensionFactories, ...options } = {}) {
  pi.initTheme("dark");
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd, agentDir, noExtensions: true, noContextFiles: true,
    additionalExtensionPaths: [fileURLToPath(new URL("../index.ts", import.meta.url))],
    extensionFactories,
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const faux = ai.fauxProvider({
    models: [{ id: "thinker", reasoning: true }],
    tokenSize: { min: 64, max: 64 }, // One deterministic delta per short fixture block.
  });
  const modelRuntime = await pi.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await pi.createAgentSession({
    cwd, agentDir, modelRuntime, model: faux.getModel(), resourceLoader, tools: [], ...options,
  });
  const errors = [];
  t.after(() => {
    session.dispose();
    assert.deepEqual(errors, []);
  });
  const { theme } = session.extensionRunner.getUIContext();
  const bind = () => session.bindExtensions({ mode: "tui", uiContext: { theme }, onError: (e) => errors.push(e) });
  return { session, provider: faux, theme, bind };
}

function renderer(session, entry) {
  return new AssistantMessageComponent(
    entry?.message, false, undefined, undefined, 1,
    session.extensionRunner.getMarkdownTransformers(), entry?.id, entry?.timestamp,
  );
}

// Remove only the new paragraphs. Compare every remaining cell, including ANSI, at the same width.
function assertExpanded(lines, message, theme, width, count = 1) {
  const body = [...lines];
  const label = theme.fg("accent", "Thinking:");
  for (let i = 0; i < count; i++) {
    const index = body.findIndex((line) => line.includes(label));
    assert.ok(index >= 0, "missing accent label");
    assert.equal(visible(body[index]).trim(), "Thinking:");
    assert.equal(visible(body[index + 1]).trim(), "");
    body.splice(index, 2);
  }
  assert.deepEqual(body, new AssistantMessageComponent(message).render(width));
}

test("streaming and completed Markdown keep Pi's layout across redraws and width changes", async (t) => {
  const { session, theme, bind } = await openSession(t);
  await bind();
  const live = renderer(session);
  for (const [partial, suffix] of [
    ["# Title", "\n\nBody"],
    ["```\nopen code", "\n```"],
    ["| A | B |\n|---|---|", "\n| one | two |"],
    ["- first", "\n- second"],
    ["> a quotation that wraps at narrow widths", "\n> continued"],
  ]) {
    const pending = assistant(thinking(partial), { stopReason: "pending" });
    live.updateContent(pending, true);
    assertExpanded(live.render(60), pending, theme, 60);
    const final = assistant(thinking(partial + suffix));
    live.updateContent(final, false);
    assertExpanded(live.render(60), final, theme, 60);
    live.invalidate();
    assertExpanded(live.render(60), final, theme, 60);
    assertExpanded(live.render(24), final, theme, 24);
  }
});

test("Pi groups adjacent thinking, keeps its own collapsed labels and repaints with the current theme", async (t) => {
  const { session, theme, bind } = await openSession(t);
  await bind();
  const message = assistant([thinking("first"), thinking("adjacent"), text("answer"), thinking("second")]);
  const live = renderer(session);
  live.updateContent(message, false);
  const dark = live.render(60);
  assertExpanded(dark, message, theme, 60, 2);
  assert.deepEqual(dark.map((line) => visible(line).trim()).filter(Boolean), [
    "Thinking:", "first", "adjacent", "answer", "Thinking:", "second",
  ]);
  const first = dark.find((line) => line.includes("first"));
  assert.ok(first.includes(theme.getFgAnsi("thinkingText")));
  assert.ok(first.includes("\x1b[3m"), "native thinking remains italic");
  live.setHideThinkingBlock(true);
  assert.deepEqual(live.render(60), new AssistantMessageComponent(message, true).render(60));
  live.setHideThinkingBlock(false);
  assert.deepEqual(live.render(60), dark);
  const accent = theme.fg("accent", "Thinking:");
  pi.initTheme("light");
  live.invalidate();
  assert.notEqual(theme.fg("accent", "Thinking:"), accent);
  assertExpanded(live.render(60), message, theme, 60, 2);
});

for (const reason of ["resume", "fork"]) {
  test(`/${reason}: a draw before session_start stays native until Pi invalidates the cached lines`, async (t) => {
    const source = SessionManager.create(cwd);
    const original = assistant([thinking("  restored body  \n"), text("answer")]);
    source.appendMessage(structuredClone(original));
    const file = source.getSessionFile();
    const sessionManager = reason === "resume" ? SessionManager.open(file) : SessionManager.forkFrom(file, cwd);
    const { session, theme, bind } = await openSession(t, {
      sessionManager, sessionStartEvent: { type: "session_start", reason },
    });
    const entry = sessionManager.getEntries().find((e) => e.message?.role === "assistant");
    const restored = renderer(session, entry);
    const native = new AssistantMessageComponent(original).render(60);
    // An earlier extension can delay session_start long enough for the first draw.
    assert.deepEqual(restored.render(60), native);
    await bind();
    assert.deepEqual(restored.render(60), native);
    assertExpanded(restored.render(40), original, theme, 40);
    assert.deepEqual(entry.message.content, original.content);
  });
}

test("display transformers never change stream events, tool continuation, saved history or export", async (t) => {
  const first = [
    { ...thinking(" \t:check: café 雪\r\n "), thinkingSignature: "opaque+/=\n" },
    thinking("  unsigned  "),
    { ...thinking("empty signature"), thinkingSignature: "" },
    text("between runs"),
    { ...thinking(""), redacted: true, thinkingSignature: "redacted+/=" },
    thinking(" \t\r\n"),
    text("next"),
    thinking("  Thinking: literal prefix\n"),
    text("last"),
    thinking("\x1b[32mThinking:\x1b[39m legacy"),
    ai.fauxToolCall("ping", {}, { id: "ping-1" }),
  ];
  const expected = [first, [text("done")]];
  const streamed = [];
  const ended = [];
  let downstream;
  function observer(ext) {
    ext.registerMarkdownTransformer((markdown, { messageType }) => {
      if (messageType === "assistant-thinking") downstream ??= markdown;
      return markdown.replace(":check:", "✓");
    });
    ext.on("message_update", ({ message, assistantMessageEvent: event }) => {
      if (event.type === "thinking_delta" || event.type === "thinking_end") {
        streamed.push(structuredClone([
          event.type, event.delta ?? event.content, event.partial.content, message.content,
        ]));
      }
    });
    ext.on("message_end", ({ message }) => {
      if (message.role === "assistant") ended.push(structuredClone(message.content));
    });
  }
  const { session, provider, theme, bind } = await openSession(t, {
    extensionFactories: [observer], tools: ["ping"],
    customTools: [{
      name: "ping", label: "Ping", description: "Return pong", parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [text("pong")], details: {} }),
    }],
  });
  await bind();
  const live = renderer(session);
  let partialFrame;
  let finalFrame;
  session.subscribe(({ type, message, assistantMessageEvent }) => {
    if (message?.role !== "assistant" || finalFrame) return;
    live.updateContent(message, type !== "message_end");
    const lines = live.render(60);
    if (assistantMessageEvent?.type === "thinking_delta") partialFrame ??= lines;
    if (type === "message_end") finalFrame = lines;
  });
  let continuation;
  provider.setResponses([
    assistant(structuredClone(first), { stopReason: "toolUse" }),
    ({ messages }) => {
      continuation = structuredClone(messages);
      return assistant("done");
    },
  ]);
  await session.prompt("Ping");
  assert.equal(provider.state.callCount, 2);
  // Pi's faux provider sends signatures and redaction metadata only on the final message.
  const partial = first.map((block) => block.type === "thinking" ? thinking(block.thinking) : block);
  assert.deepEqual(streamed, partial.flatMap((block, i) => {
    if (block.type !== "thinking") return [];
    const prefix = partial.slice(0, i + 1);
    return ["thinking_delta", "thinking_end"].map((type) => [type, block.thinking, prefix, prefix]);
  }));
  assert.deepEqual(ended, expected);
  assert.deepEqual(continuation.filter((m) => m.role !== "system").map((m) => [m.role, m.content]), [
    ["user", [text("Ping")]], ["assistant", first], ["toolResult", [text("pong")]],
  ]);
  assert.equal(visible(downstream), "Thinking:\n\n:check: café 雪");
  const expanded = thinking("✓ café 雪");
  const displayed = assistant([expanded, ...first.slice(1)]);
  assertExpanded(partialFrame, assistant(expanded), theme, 60);
  assertExpanded(finalFrame, displayed, theme, 60);

  await session.reload();
  assert.deepEqual(session.messages.filter((m) => m.role === "assistant").map((m) => m.content), expected);
  live.invalidate();
  assert.deepEqual(live.render(60), new AssistantMessageComponent(displayed).render(60), "old UI released");
  const saved = SessionManager.open(session.sessionManager.getSessionFile()).getEntries();
  const assistants = (entries) => entries.filter((e) => e.message?.role === "assistant");
  assert.deepEqual(assistants(saved).map((e) => e.message.content), expected);
  assertExpanded(renderer(session, assistants(saved)[0]).render(60), displayed, theme, 60);
  const html = readFileSync(await session.exportToHtml(join(cwd, "session.html")), "utf8");
  const data = html.match(/<script id="session-data"[^>]*>([^<]+)<\/script>/);
  assert.ok(data, "Pi export contains session data");
  const { entries } = JSON.parse(Buffer.from(data[1], "base64").toString("utf8"));
  assert.deepEqual(assistants(entries).map((e) => e.message.content), expected);
});
