import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { onReloadShutdown } from "./extension-lifecycle.js";

// Pi added this display hook after the versions covered by our peer types.
export type MarkdownTransformer = (
  markdown: string,
  context: { messageType: string },
) => string;

type PiWithMarkdownTransformer = ExtensionAPI & {
  registerMarkdownTransformer?(transformer: MarkdownTransformer): void;
};

const registeredThinkingApis = new WeakSet<ExtensionAPI>();

export function registerThinkingLabeling(pi: PiWithMarkdownTransformer): void {
  if (typeof pi.registerMarkdownTransformer !== "function" || registeredThinkingApis.has(pi)) {
    return;
  }
  registeredThinkingApis.add(pi);

  let ui: ExtensionContext["ui"] | undefined;
  pi.on("session_start", (_event, ctx) => {
    ui = ctx?.hasUI === false ? undefined : ctx?.ui;
  });

  onReloadShutdown(pi, () => {
    ui = undefined;
    registeredThinkingApis.delete(pi);
  });

  pi.registerMarkdownTransformer((markdown, { messageType }) => {
    if (messageType !== "assistant-thinking" || !ui) {
      return markdown;
    }

    // Ignore whitespace and legacy ANSI styling only when checking for a visible label.
    const visible = stripVTControlCharacters(markdown).trimStart();
    if (!visible || /^thinking:/i.test(visible)) {
      return markdown;
    }

    try {
      // A separate paragraph lets Pi render the original block Markdown and thinking style.
      const label = ui.theme?.fg("accent", "Thinking:");
      return label ? `${label}\n\n${markdown}` : markdown;
    } catch {
      return markdown;
    }
  });
}
