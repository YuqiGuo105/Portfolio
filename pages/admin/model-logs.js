import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { ArrowUpRight, ChevronDown, RefreshCw, Search } from "lucide-react";
import AdminLayout from "../../src/components/admin/AdminLayout";
import { DataState, PageHeader, StatusPill, adminStyles as ui } from "../../src/components/admin/AdminUI";
import { adminApi } from "../../src/lib/adminApi";
import styles from "../../src/components/admin/ModelLogs.module.css";

const runPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const time = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const count = (value) => value == null ? "N/A" : value.toLocaleString("en-US");
const cost = (value) => value == null ? "N/A" : "$" + Number(value).toFixed(6);

export default function ModelLogsPage() {
  const router = useRouter();
  const runId = typeof router.query.runId === "string" && runPattern.test(router.query.runId)
    ? router.query.runId : "";
  return (
    <AdminLayout requiredPermission="operations.manage">
      {router.isReady && <ModelLogs key={runId} runId={runId} />}
    </AdminLayout>
  );
}

function ModelLogs({ runId }) {
  const [input, setInput] = useState(runId);
  const initial = useRef({ source: "recent", hours: runId ? 720 : 24, status: "", search: runId });
  const [filters, setFilters] = useState(initial.current);
  const [result, setResult] = useState(null);
  const [enabled, setEnabled] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const current = useRef(null);
  const { source, hours, status } = filters;
  const rows = result?.items || [];

  const load = useCallback(async (next, last) => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setLoading(true);
    setError("");
    if (!last) setResult(null);
    setFilters(next);
    const params = { source: next.source, hours: next.hours, status: next.status };
    if (next.search) params[runPattern.test(next.search) ? "runId" : "q"] = next.search;
    if (last) Object.assign(params, { before: last.createdAt, beforeId: last.eventId });
    try {
      const data = await adminApi.modelLogs.list(params, request.signal);
      if (request.signal.aborted) return;
      if (data.source !== next.source || !Array.isArray(data.items)) throw new Error("Invalid log response.");
      setEnabled(data.bigQueryEnabled === true);
      setResult(previous => last ? { ...data, items: [...(previous?.items || []), ...data.items] } : data);
    } catch (failure) {
      if (!request.signal.aborted) setError(failure.message || "Cannot load model logs.");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(initial.current);
    return () => current.current?.abort();
  }, [load]);

  const apply = (change = {}) => load({ ...filters, search: input.trim(), ...change });
  const more = () => load(filters, rows[rows.length - 1]);
  const failed = rows.filter((r) => r.status === "failed").length;
  const timed = rows.filter((r) => r.operation !== "voice_live" && r.latencyMs != null);
  const voice = rows.filter((r) => r.operation === "voice_live").length;
  const priced = rows.filter((r) => r.costUsd != null);
  const metrics = [
    ["Calls shown", count(rows.length), count(voice) + " live voice session" + (voice === 1 ? "" : "s")],
    ["Failed", count(failed), count(rows.filter((r) => r.status === "cancelled").length) + " cancelled"],
    ["Avg. latency", timed.length ? count(Math.round(timed.reduce((n, r) => n + r.latencyMs, 0) / timed.length)) + " ms" : "N/A",
      count(timed.length) + " non-live calls"],
    ["Est. cost", priced.length ? cost(priced.reduce((n, r) => n + Number(r.costUsd), 0)) : "N/A",
      count(priced.length) + " priced calls"],
  ];
  return (
    <div className={`${ui.page} ${styles.logs}`}>
      <PageHeader title="Model logs" subtitle="Mr. Pot · Model calls and usage receipts"
        actions={<>
          <div className={ui.segmented} role="group" aria-label="Log source">
            {["recent", "bigquery"].map((value) => (
              <button key={value} className={`${ui.segment} ${value === source ? ui.segmentActive : ""}`}
                disabled={value === "bigquery" && !enabled} aria-pressed={value === source}
                onClick={() => apply({ source: value })}>
                {value === "recent" ? "Recent" : enabled === false ? "BigQuery · Off" : "BigQuery"}
              </button>
            ))}
          </div>
          <button className={ui.buttonSecondary} disabled={loading} onClick={() => apply()}>
            <RefreshCw size={14} /> Refresh
          </button>
        </>} />
      <section className={ui.metrics} aria-label="Loaded calls">
        {metrics.map(([name, value, hint]) => (
          <div className={ui.metric} key={name}>
            <div className={ui.metricLabel}>{name}</div>
            <div className={ui.metricValue} style={{ fontSize: 23 }}>{result ? value : "..."}</div>
            <div className={ui.metricHint}>{result ? hint : ""}</div>
          </div>
        ))}
      </section>
      <section className={ui.panel}>
        <form className={`${ui.toolbar} ${styles.filters}`}
          onSubmit={(event) => { event.preventDefault(); apply(); }}>
          <div className={`${ui.toolbarGroup} ${styles.search}`}>
            <div className={ui.searchWrap} style={{ minWidth: 0, flex: 1 }}>
              <Search className={ui.searchIcon} size={15} />
              <input className={ui.input} type="search" value={input} maxLength={100}
                aria-label="Model, operation or run ID" placeholder="Model, voice or run ID"
                onChange={(event) => setInput(event.target.value)} />
            </div>
            <button type="submit" className={ui.buttonPrimary}>Search</button>
          </div>
          <select className={ui.select} aria-label="Call outcome" value={status}
            onChange={(event) => apply({ status: event.target.value })}>
            <option value="">All outcomes</option><option value="success">Success</option>
            <option value="failed">Failed</option><option value="cancelled">Cancelled</option>
          </select>
          <div className={`${ui.segmented} ${styles.period}`} role="group" aria-label="Time range">
            {[[24, "24h"], [168, "7d"], [720, "30d"]].map(([value, label]) => (
              <button type="button" key={value} className={`${ui.segment} ${value === hours ? ui.segmentActive : ""}`}
                aria-pressed={value === hours} onClick={() => apply({ hours: value })}>{label}</button>
            ))}
          </div>
        </form>
        <DataState loading={loading && !result} empty={!rows.length} error={!result && error} onRetry={() => apply()}>
          <div className={ui.tableWrap}>
            <table className={ui.table} aria-label="Model calls">
              <thead><tr>
                {["Time", "Model", "Operation", "Outcome", "Elapsed", "Tokens in / out", "Est. USD", "Conversation"]
                  .map((name) => <th key={name}>{name}</th>)}
              </tr></thead>
              <tbody>{rows.map((row) => (
                <tr key={row.eventId} className={ui.numeric}>
                  <td><time dateTime={row.createdAt} title={row.createdAt}>{time.format(new Date(row.createdAt))}</time></td>
                  <td><strong>{row.model}</strong><div className={ui.secondaryCell}>{row.provider}</div></td>
                  <td className={ui.mono}>{row.operation === "voice_live" ? "Live voice" : row.operation}</td>
                  <td><StatusPill value={{ success: "Completed", failed: "Failed", cancelled: "Cancelled" }[row.status] || "Unknown"} />
                    {row.errorType && <div className={ui.secondaryCell}>{row.errorType}</div>}</td>
                  <td data-label="Elapsed">{row.latencyMs == null ? "N/A" : row.operation === "voice_live"
                    ? (row.latencyMs / 1000).toFixed(1) + " s" : count(row.latencyMs) + " ms"}</td>
                  <td data-label="Tokens in / out">{count(row.inputTokens)} / {count(row.outputTokens)}</td>
                  <td data-label="Est. cost">{cost(row.costUsd)}</td>
                  <td>{row.runId ? (
                    <a className={ui.mono} href={`/admin/conversations?runId=${encodeURIComponent(row.runId)}`}
                      title={row.runId}>{row.runId.slice(0, 8)} <ArrowUpRight size={12} /></a>
                  ) : "N/A"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {result?.hasMore && <div className={ui.toolbar}>
            {error && <span role="alert">{error}</span>}
            <button className={ui.buttonSecondary} onClick={more} disabled={loading}>
              <ChevronDown size={15} /> {loading ? "Loading" : "Load more"}
            </button>
          </div>}
        </DataState>
      </section>
    </div>
  );
}
