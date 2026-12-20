import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Activity, ArrowLeft, ArrowUpRight, Bot, ChartColumn, ChartLine, ChevronLeft,
  ChevronRight, CircleHelp, Eye, MapPin, Monitor, MousePointerClick,
  Smartphone, Tablet, Users,
} from "lucide-react";
import Layout from "../src/layout/Layout";
import SeoHead, { absoluteUrl } from "../src/components/SeoHead";
import { loadWorld } from "../src/lib/globePins.mjs";
import VideoAnalytics from "../src/components/VideoAnalytics";
import styles from "../src/components/VisitorAnalytics.module.css";

const LiveGlobe = dynamic(() => import("../src/components/LiveGlobe"), { ssr: false });
const API_BASE = (process.env.NEXT_PUBLIC_ANALYTICS_API_URL || "/api/analytics").replace(/\/$/, "");
const SSR_UPSTREAM = (
  process.env.ANALYTICS_API_URL
  || "https://portfolio-analytics-aggregator-702193211434.us-central1.run.app"
).replace(/\/$/, "");

const DEFAULT_RANGE = "30d";
const RANGES = { "7d": "7 days", "30d": "30 days", "90d": "90 days", all: "All time" };
const KPIS = [
  ["uniqueVisitors", "Visitors", Users],
  ["pageViews", "Page views", Eye],
  ["events", "Total events", Activity],
  ["clicks", "Clicks", MousePointerClick],
];
const DEVICES = { desktop: Monitor, mobile: Smartphone, tablet: Tablet, bot: Bot };
const names = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames("en", { type: "region" }) : null;
const countryName = code => /^[A-Z]{2}$/.test(code) && names ? names.of(code) : code || "Unknown";
const count = value => value == null ? "\u2014" : Number(value).toLocaleString("en-US");
const share = (value, total) => total > 0 ? Math.min(100, 100 * value / total) : 0;
const percent = n => n > 0 && n < 0.1 ? "<0.1%" : n.toFixed(1) + "%";
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const day = iso => {
  const date = new Date(iso);
  return MONTHS[date.getUTCMonth()] + " " + date.getUTCDate();
};

export async function getServerSideProps({ res }) {
  let initialSummary = null;
  try {
    const upstream = await fetch(`${SSR_UPSTREAM}/api/public/visits/summary?window=${DEFAULT_RANGE}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(3000),
    });
    if (upstream.ok) {
      const snapshot = await upstream.json();
      // Node and WebKit can use different region names. Hydrate the exact
      // server labels instead of asking the browser to reproduce them.
      if (snapshot?.totals) initialSummary = {
        ...snapshot,
        topCountries: (snapshot.topCountries || []).map(row => ({ ...row, label: countryName(row.country) })),
      };
    }
  } catch {
    // Retry a cold aggregator from the client without blocking the page.
  }
  res?.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=600");
  return { props: { initialSummary } };
}

export default function AnalyticsPage({ initialSummary }) {
  const [range, setRange] = useState(DEFAULT_RANGE);
  const [data, setData] = useState({ range: DEFAULT_RANGE, summary: initialSummary });
  const [projection, setProjection] = useState(null);
  const [retry, setRetry] = useState(0);
  const current = data.range === range ? data : null;
  const summary = current?.summary;
  const areas = projection?.range === range ? projection : null;
  const loading = !summary && !current?.failed;
  const total = Number(summary?.totals?.pageViews || 0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort(), 12000);
    let active = true;
    fetch(`${API_BASE}/visits/summary?window=${range}`, { signal })
      .then(res => {
        if (!res.ok) throw Error("Summary unavailable");
        return res.json();
      })
      .then(result => {
        if (!result?.totals) throw Error("Missing totals");
        if (active) setData({ range, summary: result });
      })
      .catch(() => {
        if (active) setData(last => ({ range, failed: true, summary: last.range === range ? last.summary : null }));
      })
      .finally(() => clearTimeout(timeout));

    // Share the globe's coarse projection, but never hold the charts up for the map.
    loadWorld("/api/analytics", range).then(result => {
      if (active) setProjection({ range, count: result.pins.length, complete: result.complete });
    }, () => {
      if (active) setProjection({ range, failed: true });
    });
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [range, retry]);

  const fallback = loading ? "Loading\u2026" : summary ? "No page views in this period." : "Data unavailable.";
  return (
    <Layout>
      <SeoHead title="Visitor Analytics" description="Visitor traffic, page views, locations, devices and video playback on yuqi.site."
        url={absoluteUrl("/analytics")} noindex />
      <section className={styles.dashboard} aria-label="Visitor analytics">
        <div className={styles.inner}>
          <Link href="/#visitor-insights" passHref>
            <a className={styles.back}><ArrowLeft size={15} /> Back to dashboard</a>
          </Link>
          <div className={styles.heading}>
            <h1>Visitor Analytics</h1>
            <div className={styles.ranges} role="group" aria-label="Time range">
              {Object.entries(RANGES).map(([key, label]) => (
                <button type="button" key={key} aria-pressed={key === range} onClick={() => setRange(key)}>{label}</button>
              ))}
            </div>
          </div>
          {(current?.failed || areas?.failed) && (
            <div className={styles.notice} role="alert">
              {current?.failed && (summary ? "Refresh failed. Showing the last available summary. " : "Traffic summary unavailable. ")}
              {areas?.failed && "Visitor map data unavailable."}
              <button type="button" onClick={() => {
                setData(last => ({ ...last, failed: false }));
                setProjection(null);
                setRetry(n => n+1);
              }}>Retry</button>
            </div>
          )}
          <dl className={styles.metrics} aria-busy={loading}>
            {KPIS.map(([key, label, Icon]) => (
              <div key={key}>
                <dt><Icon size={17} strokeWidth={1.9} />{label}</dt>
                <dd>{loading ? <span className={styles.skeleton} /> : count(summary?.totals?.[key])}</dd>
              </div>
            ))}
          </dl>

          <div className={styles.split}>
            <section aria-label="Visitor map">
              <div className={styles.sectionHead}>
                <h2>Visitor map</h2>
                <span><MapPin size={14} />
                  {areas?.count != null ? count(areas.count) + (areas.complete ? "" : "+") : "\u2014"} {areas?.count === 1 ? "area" : "areas"}
                </span>
              </div>
              <div className={styles.world}>
                <LiveGlobe key={retry} globeProps={{ supabase: false, apiBase: "/api/analytics", window: range }} />
              </div>
            </section>
            <Countries key={range} rows={summary?.topCountries || []} total={total} fallback={fallback} />
            <Traffic key={"trend-" + range} series={summary?.timeSeries || []} fallback={fallback} />
            <Devices rows={summary?.topDevices || []} total={total} fallback={fallback} />
          </div>
          <VideoAnalytics range={range} />
          <div className={styles.credit}>
            <a href="https://github.com/YuqiGuo105/portfolio-analytics-platform" target="_blank" rel="noopener noreferrer">
              Analytics platform <ArrowUpRight size={15} />
            </a>
          </div>
        </div>
      </section>
    </Layout>
  );
}

const PAGE_SIZE = 7;
function Countries({ rows, total, fallback }) {
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const start = Math.min(last, page) * PAGE_SIZE;
  return (
    <section aria-label="Top countries">
      <div className={styles.sectionHead}>
        <h2>Top countries</h2>
        {last > 0 && (
          <div className={styles.controls}>
            <button type="button" title="Previous countries" aria-label="Previous countries" disabled={start === 0}
              onClick={() => setPage(start / PAGE_SIZE - 1)}><ChevronLeft size={17} /></button>
            <span aria-live="polite">{start / PAGE_SIZE + 1} / {last + 1}</span>
            <button type="button" title="Next countries" aria-label="Next countries" disabled={page >= last}
              onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button>
          </div>
        )}
      </div>
      <div className={styles.countries}>
        <div className={styles.row}><span>Country</span><span>Views</span><span>Share</span></div>
        {rows.slice(start, start + PAGE_SIZE).map(({ country, count: views, label = countryName(country) }) => {
          const pct = share(views, total);
          return (
            <div key={country} className={styles.row}>
              <span><span className={styles.code}>{country || "--"}</span>
                <span className={styles.country} title={label}>{label}</span>
              </span>
              <strong>{count(views)}</strong><span>{percent(pct)}</span>
              <i style={{ width: pct + "%" }} />
            </div>
          );
        })}
        {!rows.length && <p className={styles.empty}>{fallback}</p>}
      </div>
    </section>
  );
}

function Devices({ rows, total, fallback }) {
  return (
    <section aria-label="Devices">
      <div className={styles.sectionHead}><h2>Devices</h2><span>Page views</span></div>
      {rows.length ? (
        <div className={styles.devices}>
          <div className={styles.stack} aria-hidden="true">
            {rows.map(d => <i key={d.deviceType} style={{ width: share(d.count, total) + "%" }} />)}
          </div>
          {rows.map(({ deviceType, count: views }) => {
            const label = (deviceType || "Unknown").toLowerCase();
            const Icon = DEVICES[label] || CircleHelp;
            return (
              <div key={label} className={styles.row}>
                <span><i /><Icon size={16} />{label}</span>
                <strong>{count(views)}</strong><span>{percent(share(views, total))}</span>
              </div>
            );
          })}
        </div>
      ) : <p className={styles.empty}>{fallback}</p>}
    </section>
  );
}

function Traffic({ series, fallback }) {
  const [bars, setBars] = useState(false);
  const [selected, setSelected] = useState(null);
  const max = Math.max(1, ...series.map(d => Number(d.count)));
  const unit = 10 ** Math.floor(Math.log10(max / 4));
  const step = Math.max(1, Math.ceil(max / 4 / unit) * unit);
  const x = i => 100 * (i + 0.5) / series.length;
  const y = d => 100 * (1 - Number(d.count) / (4 * step));
  const points = series.map((d, i) => x(i) + "," + y(d)).join(" ");
  const last = series.length - 1;
  const active = series[selected] ? selected : last;
  const label = i => day(series[i].bucketTime);
  const ticks = Array.from({length: Math.min(series.length, 5)}, (_, i) => Math.round(i * last / Math.min(4, last || 1)));
  const select = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const index = Math.floor((e.clientX - rect.left) / rect.width * series.length);
    setSelected(Math.max(0, Math.min(index, last)));
  };
  return (
    <section aria-label="Daily page views">
      <div className={styles.sectionHead}>
        <h2>Daily page views</h2>
        <div className={styles.controls}>
          {[[false, ChartLine, "Line chart"], [true, ChartColumn, "Bar chart"]].map(([bar, Icon, name]) => (
            <button type="button" key={name} title={name} aria-label={name} aria-pressed={bars === bar}
              onClick={() => setBars(bar)}><Icon size={16} /></button>
          ))}
        </div>
      </div>
      {series.length ? (
        <div className={styles.chart}>
          <div className={styles.plot} role="slider" tabIndex={0} aria-label="Page views by date"
            aria-valuemin={0} aria-valuemax={last} aria-valuenow={active}
            aria-valuetext={label(active) + ": " + count(series[active].count) + " page views"}
            onPointerMove={select} onPointerDown={select}
            onPointerLeave={e => { if (e.pointerType === "mouse") setSelected(null); }}
            onFocus={() => setSelected(index => index ?? last)}
            onBlur={() => setSelected(null)}
            onKeyDown={e => {
              const target = {ArrowLeft: active - 1, ArrowRight: active + 1, ArrowDown: active - 1,
                ArrowUp: active + 1, Home: 0, End: last}[e.key];
              if (target == null) return;
              e.preventDefault();
              setSelected(Math.max(0, Math.min(target, last)));
            }}>
            {[0,1,2,3,4].map(i => <span key={i} className={styles.gridline} style={{bottom:i*25+"%"}}>
              <span>{count(step*i)}</span></span>)}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="traffic-fill" x2="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity=".25" /><stop offset="1" stopColor="currentColor" stopOpacity=".02" />
                </linearGradient>
              </defs>
              {bars || !last ? series.map((d, i) => {
                const width = Math.min(6, 72 / series.length);
                return <rect key={d.bucketTime} x={x(i)-width/2} y={y(d)} width={width} height={100-y(d)}
                  fill="currentColor" opacity={selected == null || selected === i ? 1 : 0.45} />;
              }) : <>
                <polygon points={x(0)+",100 "+points+" "+x(last)+",100"} fill="url(#traffic-fill)" />
                <polyline points={points} stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round"
                  strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
              </>}
            </svg>
            {ticks.map(i => <span className={styles.tick} key={i} style={{left:x(i)+"%"}}>{label(i)}</span>)}
            {selected != null && (
              <>
                <span className={styles.cursor} style={{left:x(active)+"%"}}>
                  <i style={{top:y(series[active])+"%"}} />
                </span>
                <span className={styles.tip} style={{left:`clamp(66px, ${x(active)}%, 100% - 66px)`, top: y(series[active]) < 25 ? "60%" : "-12px"}}>
                  {label(active)} <b>{count(series[active].count)}</b>
                </span>
              </>
            )}
          </div>
        </div>
      ) : <p className={styles.empty}>{fallback}</p>}
    </section>
  );
}
