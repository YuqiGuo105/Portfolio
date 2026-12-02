// Same-origin proxy → portfolio-analytics-platform aggregator service.
//
// Why a proxy: the aggregator runs on Cloud Run and the Portfolio runs on
// Vercel, so a direct browser call needs a CORS allow-list and exposes
// the backend URL. Going through this Next.js route hides the upstream
// origin, keeps cookies same-origin, and lets us add caching + auth later.
//
// The deployed Cloud Run URL is baked in as the production default so a
// fresh Vercel deploy works without any dashboard configuration. Override
// with `ANALYTICS_API_URL` in `.env.local` for local development against
// `http://localhost:8093`.

import { liveOrBackup, valkeyJsonStore } from "../../../src/lib/server/monitoringSnapshot.mjs";
import { valkeyClient } from "../../../src/lib/rateLimiter";

// The three reads the home page makes. Their last good answer is kept in Valkey: when the
// aggregator is slow (it starts from zero after a quiet period) or down, a visitor gets that
// answer after two seconds instead of waiting, and the live answer replaces it when it arrives.
const BACKED_UP = new Set(["visits/markers?window=all", "visits/summary?window=30d", "visits/summary?days=1"]);
const UPSTREAM_TIMEOUT_MS = 8000;
const backups = valkeyJsonStore(valkeyClient, { prefix: "analytics:visits:v1" });

const PROD_DEFAULT = "https://portfolio-analytics-aggregator-702193211434.us-central1.run.app";
const UPSTREAM = (process.env.ANALYTICS_API_URL || PROD_DEFAULT).replace(/\/$/, "");

export default async function handler(req, res) {
  const { path = [] } = req.query;
  const subPath = Array.isArray(path) ? path.join("/") : String(path);

  // Forward only safe methods.
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  // Whitelist the public read prefix; nothing else from the aggregator
  // should be reachable via this proxy.
  if (!subPath.startsWith("visits/")) {
    return res.status(404).json({ error: "not_found" });
  }

  // Rebuild query string without the catch-all `path` param.
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query)) {
    if (k === "path") continue;
    if (Array.isArray(v)) v.forEach((vv) => search.append(k, vv));
    else if (v != null) search.append(k, String(v));
  }
  const qs = search.toString();
  const url = `${UPSTREAM}/api/public/${subPath}${qs ? `?${qs}` : ""}`;

  const upstream = async () => {
    const upstreamRes = await fetch(url, {
      method: req.method,
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    return { status: upstreamRes.status, type: upstreamRes.headers.get("content-type") || "application/json", body: await upstreamRes.text() };
  };
  const key = `${subPath}${qs ? `?${qs}` : ""}`;

  try {
    let answer, source = "live";
    if (req.method === "GET" && BACKED_UP.has(key)) {
      // Only a successful answer is worth keeping; anything else counts as a failed read.
      ({ value: answer, source } = await liveOrBackup({ key, store: backups, load: async () => {
        const live = await upstream();
        if (live.status !== 200) throw Object.assign(new Error(`upstream ${live.status}`), { answer: live });
        return live;
      } }));
    } else {
      answer = await upstream();
    }
    res.status(answer.status);
    res.setHeader("content-type", answer.type);
    // Live answers are cached lightly so a burst does not reach the aggregator every time.
    // A backup is not cached: the next request should get the live answer.
    res.setHeader("cache-control", source === "live" ? "public, max-age=30, s-maxage=60, stale-while-revalidate=120" : "no-store");
    res.setHeader("x-cache", source === "live" ? "LIVE" : "BACKUP");
    return res.send(answer.body);
  } catch (err) {
    if (err.answer) {
      res.status(err.answer.status);
      res.setHeader("content-type", err.answer.type);
      res.setHeader("cache-control", "no-store");
      return res.send(err.answer.body);
    }
    return res.status(502).json({ error: "upstream_unreachable", detail: err.message });
  }
}
