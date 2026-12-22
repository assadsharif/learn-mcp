// TaskStatus widget, shown in the chat with a generate_sales_report,
// start_sales_report or get_report_status result.
//
// It shows how far the report has got, then the finished report. A widget
// can't send tasks/get (MCP Apps lets it call tools only), so it checks with
// get_report_status THROUGH THE HOST (app.callServerTool): the host sends
// the call as the signed-in user, and the server checks the company again.
// get_report_status only reads, so checking uses none of the write limit.
//
// It has no Approve or Cancel button: approving is an admin's decision to
// make in the chat, and cancelling belongs to the app that follows the task.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { Report, ReportList } from "../shared/components/Report.tsx";
import { textOf } from "../shared/orders.ts";
import { type Paused, type Report as ReportData, isFinished, readReply, readToolResult, watchReport } from "../shared/task-status.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

// A check that hangs counts as no answer, so the widget can't wait for ever.
const REPLY_TIMEOUT_MS = 20_000;

const PAUSED_TEXT: Record<Paused, string> = {
  "no-answer": "The report's progress couldn't be checked. The report itself may still be running.",
  "too-long": "This is taking longer than usual, so automatic checking has stopped. The report may still be running.",
};

function TaskStatus() {
  const { app, connected, error, result } = useStockroomApp("Stockroom TaskStatus");
  const [latest, setLatest] = useState<ReportData | null>(null);
  const [paused, setPaused] = useState<Paused | null>(null);
  // Goes up by one with each press of Check again, which starts a new watch.
  const [round, setRound] = useState(0);

  // A new tool result starts over, with the report that result names.
  useEffect(() => {
    setLatest(null);
    setRound(0);
  }, [result]);

  useEffect(() => {
    setPaused(null);
    if (!app || !result || result.isError) return;
    const shown = readToolResult(result.structuredContent);
    if (shown.kind !== "report") return; // no ID: ask nothing
    if (isFinished(shown.report.status) && !shown.partial) return;
    const { reportId } = shown.report;
    return watchReport({
      ask: async () =>
        readReply(await app.callServerTool({ name: "get_report_status", arguments: { report_id: reportId } }, { timeout: REPLY_TIMEOUT_MS }), reportId),
      onReport: setLatest,
      onPaused: setPaused,
      now: shown.partial || round > 0,
    });
  }, [app, result, round]);

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (result?.isError) return <p className="sr-error" role="alert">{textOf(result) || "The report couldn't be started."}</p>;

  const shown = readToolResult(result?.structuredContent);
  if (shown.kind === "starting") return <p role="status">Report is being started</p>;
  if (shown.kind === "unreadable") return <p className="sr-error" role="alert">The report arrived in a shape this screen doesn't recognise.</p>;
  if (shown.kind === "list") {
    return <ReportList title="Newest sales reports" reports={shown.reports} />;
  }

  return (
    <>
      <Report report={latest ?? shown.report} />
      {paused && (
        <div role="alert">
          <p>{PAUSED_TEXT[paused]}</p>
          <button type="button" onClick={() => setRound(round + 1)}>
            Check again
          </button>
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
