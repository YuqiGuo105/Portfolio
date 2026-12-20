import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, CheckCheck, ChevronDown, Clock, Play, Timer } from "lucide-react";
import { watchPath } from "../lib/media/videoSearch.mjs";
import styles from "./VisitorAnalytics.module.css";

const mediaBase = (process.env.NEXT_PUBLIC_MEDIA_BASE_URL || "").replace(/\/+$/, "");
const count = value => value.toLocaleString("en-US");
const duration = seconds => {
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return count(Math.floor(minutes / 60)) + "h " + minutes % 60 + "m";
  return (minutes ? minutes + "m " : "") + seconds % 60 + "s";
};

function VideoCover({ poster }) {
  const [failed, setFailed] = useState(false);
  const valid = mediaBase && /^media\/[a-zA-Z0-9/_ .-]+$/.test(poster) && !poster.split("/").includes("..");
  return (
    <span className={styles.videoCover} aria-hidden="true">
      {valid && !failed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={mediaBase + "/" + poster.split("/").map(encodeURIComponent).join("/")}
          alt="" loading="lazy" onError={() => setFailed(true)} />
      )}
      <Play size={13} fill="currentColor" />
    </span>
  );
}

const validStats = row => [row?.plays, row?.watchSeconds, row?.completions].every(n => Number.isSafeInteger(n) && n >= 0)
  && row.plays > 0 && row.completions <= row.plays;

export default function VideoAnalytics({ range }) {
  const [metric, setMetric] = useState("plays");
  const [limit, setLimit] = useState(5);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState(null);
  const current = result?.window === range ? result : null;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    fetch("/api/analytics/visits/videos?window=" + range, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw Error("Video statistics unavailable");
        return response.json();
      })
      .then(data => {
        if (data?.window !== range || !Number.isInteger(data.minBucketCount) || data.minBucketCount < 1
            || !Array.isArray(data.items) || !data.totals
            || ((data.items.length || Object.keys(data.totals).length) && !validStats(data.totals))
            || !data.items.every(v => validStats(v) && v.plays >= data.minBucketCount
              && /^[a-z0-9-]{1,80}$/.test(v.id) && typeof v.title === "string")) {
          throw Error("Invalid video statistics");
        }
        if (active) setResult(data);
      })
      .catch(() => { if (active) setResult({ window: range, failed: true }); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [range, retry]);

  // Both bounded rankings arrive together. Changing K or sort never refetches.
  const rows = [...(current?.items || [])].sort((a,b) => b[metric] - a[metric] || b.plays - a.plays
    || a.id.localeCompare(b.id, "en")).slice(0, limit);
  const totals = current?.totals;
  const byPlays = metric === "plays";
  return (
    <section className={styles.videoSection} aria-label="Video analytics" aria-busy={!current} id="video-analytics">
      <div className={styles.videoHeading}>
        <h2>Video playback</h2>
        <Link href="/videos"><a>Video library <ArrowUpRight size={15} /></a></Link>
      </div>
      {!current ? <p className={styles.empty} role="status">Loading video statistics…</p>
        : current.failed ? (
          <div className={styles.notice} role="alert">Video statistics unavailable.
            <button type="button" onClick={() => { setResult(null); setRetry(n => n + 1); }}>Retry</button>
          </div>
        ) : (
          <div className={styles.split}>
            <div className={styles.ranking}>
              <div className={styles.rankHead}>
                <div className={styles.sort} role="group" aria-label="Rank videos by">
                  <button type="button" aria-pressed={byPlays} onClick={() => setMetric("plays")}>Plays</button>
                  <button type="button" aria-pressed={!byPlays} onClick={() => setMetric("watchSeconds")}>Watch time</button>
                </div>
                <div className={styles.topLimit}>
                  <select aria-label="Number of top videos" value={limit} onChange={e => setLimit(Number(e.target.value))}>
                    {[3, 5, 10].map(n => <option value={n} key={n}>Top {n}</option>)}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </div>
              </div>
              {rows.length ? (
                <ol className={styles.videoRows} aria-label="Top videos">
                  {rows.map((row, i) => (
                    <li key={row.id}>
                      <Link href={watchPath(row.id) + "&play=1"} prefetch={false}>
                        <a>
                          <span className={styles.rank}>{i + 1}</span>
                          <VideoCover poster={row.poster} />
                          <span className={styles.videoTitle}>{row.title}
                            <span aria-hidden="true"><i style={{width: 100 * row[metric] / (rows[0][metric] || 1) + "%"}} /></span>
                          </span>
                          <strong>{byPlays ? count(row.plays) : duration(row.watchSeconds)}</strong>
                        </a>
                      </Link>
                    </li>
                  ))}
                </ol>
              ) : <p className={styles.empty}>No videos reached {current.minBucketCount} plays in this period.</p>}
            </div>
            <div className={styles.videoSummary}>
              <h3>All public videos</h3>
              {totals.plays ? (
                <dl>
                  <div><dt><Play size={16} />Plays</dt><dd>{count(totals.plays)}</dd></div>
                  <div><dt><Clock size={16} />Watch time</dt><dd>{duration(totals.watchSeconds)}</dd></div>
                  <div><dt><Timer size={16} />Average per play</dt><dd>{duration(Math.round(totals.watchSeconds / totals.plays))}</dd></div>
                  <div><dt><CheckCheck size={16} />Completion rate</dt><dd>{(100 * totals.completions / totals.plays).toFixed(1)}%</dd></div>
                </dl>
              ) : <p className={styles.empty}>Not enough plays to report.</p>}
              <p>Excludes previews. Rankings include videos with {current.minBucketCount}+ plays.</p>
            </div>
          </div>
        )}
    </section>
  );
}
