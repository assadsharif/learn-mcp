// The one place a widget talks to its host (Claude, ChatGPT, any MCP Apps host).
//
// It wraps the standard useApp() hook from @modelcontextprotocol/ext-apps/react
// (no client-specific API such as window.openai), and adds what every
// Stockroom widget needs:
//   - the latest tool result the host sends in (ontoolresult), so the widget
//     can draw it;
//   - the host's theme and style variables (light/dark, colours, fonts);
//   - autoResize, so the frame grows and shrinks with the content.
//
// The widget never holds a token and never fetches anything itself: data
// arrives only as tool results, and any further call goes through the host
// with app.callServerTool(), as the signed-in user, checked by the server.

import type { CallToolResult } from "@modelcontextprotocol/server";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import { useEffect, useState } from "react";

export interface StockroomAppState {
  /** The connected App, or null while connecting. */
  app: App | null;
  /** True once the host handshake has finished. */
  connected: boolean;
  /** A connection error to show the user, or null. */
  error: Error | null;
  /** The most recent tool result from the host, or null before the first one. */
  result: CallToolResult | null;
  /** The arguments the model called the tool with (e.g. list_orders' filters), or null. */
  input: Record<string, unknown> | null;
}

export function useStockroomApp(name: string): StockroomAppState {
  const [result, setResult] = useState<CallToolResult | null>(null);
  const [input, setInput] = useState<Record<string, unknown> | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    // Set handlers here, before the hook connects, so the first result is never missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (params) => setResult(params);
    },
  });

  // Copy the host's CSS variables and fonts onto the page (theme.css reads them).
  useHostStyles(app, app?.getHostContext());

  // Mirror the host's light/dark theme onto <html>, now and whenever it changes.
  useEffect(() => {
    if (!app) return;
    const applyTheme = (theme: string | undefined) => {
      document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
    };
    applyTheme(app.getHostContext()?.theme);
    // addEventListener (not the on* setter), so useHostStyles' own listener stays.
    const onChange = (ctx: { theme?: string }) => {
      if (ctx.theme) applyTheme(ctx.theme);
    };
    app.addEventListener("hostcontextchanged", onChange);
    return () => app.removeEventListener("hostcontextchanged", onChange);
  }, [app]);

  return { app, connected: isConnected, error, result, input };
}
