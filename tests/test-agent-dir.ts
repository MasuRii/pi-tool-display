import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolate extension tests from the host user's Pi agent directory. Without
// this, a real config.json under ~/.pi/agent/extensions/pi-tool-display can
// disable built-in tool overrides and make registration assertions
// environment-dependent.
const testAgentDir = mkdtempSync(join(tmpdir(), "pi-tool-display-test-agent-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;

process.once("exit", () => {
  rmSync(testAgentDir, { recursive: true, force: true });
});
