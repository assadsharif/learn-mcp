// What every widget starts with: connect, wait for the tool's result, check its
// shape with the SAME schema the server's tool promises, then draw it.
import type { App } from "@modelcontextprotocol/ext-apps/react";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { z } from "zod";
import "./theme.css";
import { useStockroomApp } from "./useStockroomApp.ts";

export const textOf = (result: CallToolResult) => {
  const first = result.content?.[0];
  return first?.type === "text" ? first.text : "";
};

type Draw<T> = (props: { app: App; data: T; input: Record<string, unknown> }) => ReactNode;

function Screen<T>({ name, schema, draw: Body }: { name: string; schema: z.ZodType<T>; draw: Draw<T> }) {
  const { app, connected, error, result, input } = useStockroomApp(name);
  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected || !app || !result) return <p className="sr-muted">Loading…</p>;
  if (result.isError) return <p className="sr-error" role="alert">{textOf(result) || "This couldn't be loaded."}</p>;
  const parsed = schema.safeParse(result.structuredContent);
  if (!parsed.success) return <p className="sr-error" role="alert">The data arrived in a shape this screen doesn't recognise. The answer in the chat is still right.</p>;
  return <Body app={app} data={parsed.data} input={input ?? {}} />;
}

export function show<T>(name: string, schema: z.ZodType<T>, draw: Draw<T>): void {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Screen name={name} schema={schema} draw={draw} />
    </StrictMode>,
  );
}

// Calls one of our tools through the host, as the signed-in user. The server
// checks everything again. Returns the result, or a sentence to show.
export async function callTool<T>(app: App, name: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<{ data: T } | { problem: string }> {
  try {
    const result = await app.callServerTool({ name, arguments: args });
    if (result.isError) return { problem: textOf(result) || "That didn't work. Nothing was changed." };
    const parsed = schema.safeParse(result.structuredContent);
    return parsed.success ? { data: parsed.data } : { problem: "It was saved, but the answer couldn't be shown. Ask in the chat to see it." };
  } catch {
    return { problem: "The chat app didn't get an answer from the server. Ask in the chat whether it went through before trying again." };
  }
}

// Tells the conversation what the user did here. Not every host supports it;
// the change is saved either way.
export const tellChat = (app: App, text: string) => void app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
