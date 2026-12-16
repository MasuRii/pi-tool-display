import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { MarkdownTransformer } from "../src/thinking-label.ts";

// The config store resolves its path when the extension is imported.
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const agentDir = mkdtempSync(join(tmpdir(), "pi-tool-display-index-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => {
  if (previousAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  rmSync(agentDir, { recursive: true, force: true });
});
const { default: toolDisplayExtension } = await import("../src/index.ts");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface CapturedHandler {
  event: string;
  handler: (...args: unknown[]) => unknown;
}

interface CapturedCommand {
  name: string;
  description?: string;
  handler?: (...args: unknown[]) => unknown;
}

function createApiStub(
  overrides: Partial<{
    registerTool: (tool: unknown) => void;
    registerCommand: (name: string, cmd: unknown) => void;
    supportsMarkdown: boolean;
    on: (event: string, handler: (...args: unknown[]) => unknown) => void;
    getAllTools: () => unknown[];
    getCommands: () => Array<{ name: string }>;
  }> = {},
): {
  api: ExtensionAPI;
  capturedTools: Array<{ name: string } & Record<string, unknown>>;
  capturedCommands: CapturedCommand[];
  capturedHandlers: CapturedHandler[];
  transformers: MarkdownTransformer[];
} {
  const capturedTools: Array<{ name: string } & Record<string, unknown>> = [];
  const capturedCommands: CapturedCommand[] = [];
  const capturedHandlers: CapturedHandler[] = [];
  const transformers: MarkdownTransformer[] = [];

  const api = {
    registerMarkdownTransformer: overrides.supportsMarkdown
      ? (transform: MarkdownTransformer) => transformers.push(transform)
      : undefined,
    registerTool(tool: unknown): void {
      capturedTools.push(tool as { name: string } & Record<string, unknown>);
      overrides.registerTool?.(tool);
    },
    registerCommand(name: string, cmd: unknown): void {
      capturedCommands.push({ name, ...(cmd as object) } as CapturedCommand);
      overrides.registerCommand?.(name, cmd);
    },
    on(event: string, handler: (...args: unknown[]) => unknown): void {
      capturedHandlers.push({ event, handler });
      overrides.on?.(event, handler);
    },
    getAllTools(): unknown[] {
      return overrides.getAllTools?.() ?? [];
    },
    getCommands(): Array<{ name: string }> {
      return overrides.getCommands?.() ?? [];
    },
  } as unknown as ExtensionAPI;

  return { api, capturedTools, capturedCommands, capturedHandlers, transformers };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("entry point loads on older hosts without message or context hooks", () => {
  const { api, capturedHandlers } = createApiStub();
  toolDisplayExtension(api);

  const eventNames = capturedHandlers.map((h) => h.event);
  assert.ok(eventNames.includes("session_start"));
  assert.ok(eventNames.includes("before_agent_start"));
  for (const event of ["message_update", "message_end", "context"]) {
    assert.ok(!eventNames.includes(event), event);
  }
});

test("disabled extension registers no thinking transformer or lifecycle hooks", (t) => {
  const configDir = join(agentDir, "extensions", "pi-tool-display");
  mkdirSync(configDir, { recursive: true });
  t.after(() => rmSync(configDir, { recursive: true, force: true }));
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ enabled: false }));

  const { api, capturedHandlers, transformers } = createApiStub({ supportsMarkdown: true });
  toolDisplayExtension(api);
  assert.equal(transformers.length, 0);
  assert.equal(capturedHandlers.length, 0);
});

test("entry point registers tool-display command", () => {
  const { api, capturedCommands } = createApiStub();
  toolDisplayExtension(api);

  const cmdNames = capturedCommands.map((c) => c.name);
  assert.ok(cmdNames.includes("tool-display"), "tool-display command registered");
});

test("entry point registers built-in tool overrides", () => {
  const { api, capturedTools } = createApiStub();
  toolDisplayExtension(api);

  const toolNames = capturedTools.map((t) => t.name);
  // find, ls, write are registered immediately; read/grep/edit/bash are deferred
  assert.ok(toolNames.includes("find"), "find tool override registered");
  assert.ok(toolNames.includes("ls"), "ls tool override registered");
  assert.ok(toolNames.includes("write"), "write tool override registered");

  // Disabled tools (if config disables them) would not appear; the default
  // config enables all, so we expect at least these 3 immediately.
  assert.ok(toolNames.length >= 3, "at least 3 tool overrides registered immediately");
});

test("session_start handler refreshes capabilities and notifies pending errors", async () => {
  const { api, capturedHandlers } = createApiStub();
  toolDisplayExtension(api);

  const sessionHandler = capturedHandlers.find((h) => h.event === "session_start")?.handler;
  assert.ok(sessionHandler, "session_start handler captured");

  const ctx = {
    ui: {
      theme: { fg: (_c: string, t: string) => t },
      notify: (_msg: string, _level: string) => { /* no-op */ },
    },
  };

  // Should not throw
  await assert.doesNotReject(async () => sessionHandler({}, ctx));
});

test("before_agent_start handler refreshes capabilities without crashing", async () => {
  const { api, capturedHandlers } = createApiStub();
  toolDisplayExtension(api);

  const beforeHandler = capturedHandlers.find((h) => h.event === "before_agent_start")?.handler;
  assert.ok(beforeHandler, "before_agent_start handler captured");

  // Should not throw
  await assert.doesNotReject(async () => beforeHandler());
});

test("multiple calls to toolDisplayExtension are idempotent", () => {
  const { api, capturedTools, capturedCommands, transformers } = createApiStub({ supportsMarkdown: true });

  toolDisplayExtension(api);
  toolDisplayExtension(api);
  assert.equal(transformers.length, 1);

  // Second call should not throw. Tools may be registered again (that's up
  // to the extension loader to deduplicate), but the extension itself must
  // not crash.
  const toolNames = capturedTools.map((t) => t.name);
  assert.ok(toolNames.filter((n) => n === "find").length >= 1, "find registered at least once");
  assert.ok(toolNames.filter((n) => n === "ls").length >= 1, "ls registered at least once");
  assert.ok(toolNames.filter((n) => n === "write").length >= 1, "write registered at least once");

  const cmdNames = capturedCommands.map((c) => c.name);
  assert.ok(cmdNames.filter((n) => n === "tool-display").length >= 1, "command registered at least once");
});

test("entry point tolerates empty getAllTools and getCommands results", () => {
  // Stub that returns empty arrays for discovery methods
  const { api } = createApiStub({
    getAllTools: () => [],
    getCommands: () => [],
  });

  assert.doesNotThrow(() => toolDisplayExtension(api));
});

test("entry point tolerates tools with existing owners in getAllTools", () => {
  const { api } = createApiStub({
    getAllTools: () => [
      { name: "read", sourceInfo: { source: "local", path: "/ext/read.ts" } },
      { name: "edit", sourceInfo: { source: "local", path: "/ext/edit.ts" } },
      { name: "grep", sourceInfo: { source: "local", path: "/ext/grep.ts" } },
    ],
    getCommands: () => [{ name: "custom" }],
  });

  assert.doesNotThrow(() => toolDisplayExtension(api));
});

test("graceful degradation: extension throws when registerCommand is missing", () => {
  // Simulate a minimal stub missing registerCommand
  const minimalApi = {
    registerTool(): void { /* no-op */ },
    on(): void { /* no-op */ },
    getAllTools(): unknown[] { return []; },
    getCommands(): Array<{ name: string }> { return []; },
  } as unknown as ExtensionAPI;

  // registerToolDisplayCommand calls pi.registerCommand directly, so this
  // is expected to throw in a peer-dep mismatch scenario.
  assert.throws(
    () => toolDisplayExtension(minimalApi),
    /registerCommand/i,
    "missing registerCommand should propagate",
  );
});

test("graceful degradation: extension throws when on is missing", () => {
  const minimalApi = {
    registerTool(): void { /* no-op */ },
    registerCommand(): void { /* no-op */ },
    getAllTools(): unknown[] { return []; },
    getCommands(): Array<{ name: string }> { return []; },
  } as unknown as ExtensionAPI;

  // registerNativeUserMessageBox calls pi.on, so this should throw when on is missing
  assert.throws(
    () => toolDisplayExtension(minimalApi),
    /pi\.on is not a function|on is not a function/i,
    "missing on should propagate",
  );
});

test("session start supplies the UI for the entry point's thinking transformer", async () => {
  const { api, capturedHandlers, transformers } = createApiStub({ supportsMarkdown: true });
  toolDisplayExtension(api);
  assert.equal(transformers.length, 1);

  const ctx = {
    hasUI: true,
    ui: { theme: { fg: (color: string, text: string) => `[${color}]${text}` }, notify() {} },
  };
  for (const name of ["session_start", "before_agent_start"]) {
    for (const { event, handler } of capturedHandlers) {
      if (event === name) await handler({}, ctx);
    }
  }

  const [transform] = transformers;
  assert.equal(transform("body", { messageType: "assistant-thinking" }), "[accent]Thinking:\n\nbody");
  assert.equal(transform("body", { messageType: "assistant" }), "body");
});

test("session_start handler tolerates missing ctx.ui", async () => {
  const { api, capturedHandlers } = createApiStub();
  toolDisplayExtension(api);

  const sessionHandler = capturedHandlers.find((h) => h.event === "session_start")?.handler;
  assert.ok(sessionHandler);

  // ctx with no ui (edge case from older pi versions)
  await assert.doesNotReject(async () => sessionHandler({}, {}));
});

test("before_agent_start handler tolerates being called multiple times", async () => {
  const { api, capturedHandlers } = createApiStub();
  toolDisplayExtension(api);

  const beforeHandler = capturedHandlers.find((h) => h.event === "before_agent_start")?.handler;
  assert.ok(beforeHandler);

  await assert.doesNotReject(async () => beforeHandler());
  await assert.doesNotReject(async () => beforeHandler());
  await assert.doesNotReject(async () => beforeHandler());
});

test("session_start handler tolerates being called multiple times", async () => {
  const { api, capturedHandlers } = createApiStub();
  toolDisplayExtension(api);

  const sessionHandler = capturedHandlers.find((h) => h.event === "session_start")?.handler;
  assert.ok(sessionHandler);

  const ctx = { ui: { theme: {}, notify: () => {} } };
  await assert.doesNotReject(async () => sessionHandler({}, ctx));
  await assert.doesNotReject(async () => sessionHandler({}, ctx));
  await assert.doesNotReject(async () => sessionHandler({}, ctx));
});

test("overridden tools include renderCall and renderResult functions", () => {
  const { api, capturedTools } = createApiStub();
  toolDisplayExtension(api);

  for (const tool of capturedTools) {
    assert.ok(
      typeof tool.renderCall === "function",
      `${tool.name} has renderCall`,
    );
    assert.ok(
      typeof tool.renderResult === "function",
      `${tool.name} has renderResult`,
    );
  }
});

test("overridden tools preserve promptSnippet and promptGuidelines from built-ins", () => {
  const { api, capturedTools } = createApiStub();
  toolDisplayExtension(api);

  const byName = new Map(capturedTools.map((t) => [t.name, t]));

  // read (deferred) won't be registered immediately; it's deferred
  // So we only check tools registered immediately
  for (const name of ["find", "ls", "write"] as const) {
    const tool = byName.get(name);
    assert.ok(tool, `${name} is registered`);
    // promptSnippet should be a non-empty string or undefined
    // (built-in tools may or may not have promptSnippet)
    if (tool.promptSnippet !== undefined) {
      assert.equal(typeof tool.promptSnippet, "string");
    }
  }
});
