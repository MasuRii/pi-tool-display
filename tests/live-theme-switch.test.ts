import assert from "node:assert/strict";
import test from "node:test";
import { renderEditDiffResult } from "../src/diff-renderer.ts";
import {
  patchNativeUserMessagePrototype,
  type PatchableUserMessagePrototype,
} from "../src/user-message-box-renderer.ts";

// Pi switches light/dark by changing the colors behind the same theme object.
function createSwitchableTheme() {
  const palettes = {
    dark: { bg: "\x1b[48;2;46;52;64m", fg: "\x1b[38;2;216;222;233m" },
    light: { bg: "\x1b[48;2;236;239;244m", fg: "\x1b[38;2;46;52;64m" },
  };
  let mode: keyof typeof palettes = "dark";
  return {
    setMode(next: keyof typeof palettes) {
      mode = next;
    },
    fg(_color: string, text: string): string {
      return `${palettes[mode].fg}${text}\x1b[39m`;
    },
    bold: (text: string): string => text,
    getFgAnsi(_color: string): string {
      return palettes[mode].fg;
    },
    getBgAnsi(_color: string): string {
      return palettes[mode].bg;
    },
  };
}

test("an edit diff picks up an in-place theme switch on the next render", () => {
  const theme = createSwitchableTheme();
  const component = renderEditDiffResult(
    { diff: "--- a/demo.ts\n+++ b/demo.ts\n@@ -0,0 +1 @@\n+const answer = 42;\n" },
    { expanded: false, filePath: "demo.ts" },
    { diffViewMode: "unified", diffIndicatorMode: "bars", diffSplitMinWidth: 80, diffCollapsedLines: 24, diffWordWrap: true } as any,
    theme,
    "",
  );

  const dark = component.render(80).join("\n");
  theme.setMode("light");
  const light = component.render(80).join("\n");

  const backgrounds = (text: string) => new Set(text.match(/\[48;2;[\d;]+m/g) ?? []);
  const darkBgs = backgrounds(dark);
  const lightBgs = backgrounds(light);
  assert.ok(darkBgs.size > 0, "the diff must draw row backgrounds");
  assert.ok(lightBgs.size > 0, "the diff must still draw row backgrounds after the switch");
  for (const bg of lightBgs) {
    assert.ok(!darkBgs.has(bg), `dark-derived background ${JSON.stringify(bg)} left after switch`);
  }
});

test("the native user message box picks up an in-place theme switch", () => {
  const theme = createSwitchableTheme();
  const prototype: PatchableUserMessagePrototype = {
    render: (width: number) => [`body ${width}`],
  };
  const instance = {};
  patchNativeUserMessagePrototype(prototype, () => theme, () => true);

  const dark = prototype.render.call(instance, 40).join("\n");
  theme.setMode("light");
  const light = prototype.render.call(instance, 40).join("\n");

  assert.ok(dark.includes("\x1b[48;2;46;52;64m"), `dark background missing:\n${dark}`);
  assert.ok(light.includes("\x1b[48;2;236;239;244m"), `light background missing:\n${light}`);
  assert.ok(!light.includes("\x1b[48;2;46;52;64m"), `dark background left after switch:\n${light}`);
});
