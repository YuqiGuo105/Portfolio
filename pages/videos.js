import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowUpRight, Play, Search } from 'lucide-react';
import DemoVideo from '../src/components/media/DemoVideo';
import SeoHead from '../src/components/SeoHead';
import { videoMatches, videoTime, watchPath } from '../src/lib/media/videoSearch.mjs';
import s from '../styles/Library.module.css';

export default function Videos() {
  const router = useRouter();
  const [all, setAll] = useState(null);
  const [failed, setFailed] = useState(false);
  const [q, setQuery] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/videos', {signal: controller.signal}).then(async res => {
      if (!res.ok) throw new Error();
      const data = await res.json();
      setAll(data.videos);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  const active = all?.find(v => v.id === router.query.video);
  const position = Math.round(Number(router.query.t) * 1000);
  const start = position > 0 && position < active?.durationMs ? position : 0;
  const rows = videoMatches(all || [], q);
  return <main className={s.page}>
    <SeoHead title="Engineering videos | Yuqi Guo" description="Find a chapter in a project demo or a line in the introduction." url="/videos" />
    <div className={s.wrap}>
      <nav className={s.nav}><Link href="/">← Yuqi Guo</Link><Link href="/engineering-lab">Engineering Lab ↗</Link></nav>
      <header><span className={s.kicker}>Engineering videos</span>
        <h1>{active?.title || 'Watch the work'}</h1>
      </header>
      {failed ? <p role="alert">Videos unavailable. <button onClick={() => router.reload()}>Try again</button></p>
        : !all ? <p role="status">Loading the video library…</p> : <>
        {router.query.video && !active && <p role="alert">This video is no longer available. Browse the library below.</p>}
        {active && <div className={s.feature}>
          <div><DemoVideo showChapters={false} key={router.asPath} demo={active} startSeconds={start / 1000} autoStart={router.query.play === '1'} placement="library" />
            <p>Start at {videoTime(start)} · {videoTime(active.durationMs)} total</p>
            <div className={s.links}>
              <Link href="/videos">All videos</Link>
              {active.href && <Link href={active.href}><a>Read the {active.contentId.startsWith('blog:') ? 'article' : 'case study'} ↗</a></Link>}
              {active.id === 'open-source' && <Link href="/engineering-lab#contributions">Explore contributions ↗</Link>}
            </div>
          </div>
          <div className={s.timeline}><h2>Chapters &amp; captions</h2>
            {active.captionsUnavailable && <p>Captions temporarily unavailable.</p>}
            {active.moments.map(m => <div key={m.source + m.startMs} className={s.line}>
              <button aria-current={m.startMs <= start && start < m.endMs ? 'true' : undefined}
                onClick={() => router.push(watchPath(active.id, m.startMs) + '&play=1', undefined, {scroll:false})}>
                <time>{videoTime(m.startMs)}</time>{m.text}
              </button>{m.href && <a href={m.href} aria-label={'View ' + m.text}>↗</a>}
            </div>)}
          </div>
        </div>}
        <label className={s.search}><Search size={22} /><input type="search" placeholder="Chapter, caption or PR number" aria-label="Search videos" maxLength={300} value={q} onChange={e=>setQuery(e.target.value)} /></label>
        <div className={s.tools}>{['All','Kafka','Kubernetes','Open source','MCP','GitHub'].map(t=>
          <button key={t} aria-pressed={(q || 'All') === t} onClick={()=>setQuery(t === 'All' ? '' : t)}>{t}</button>)}</div>
        <p role="status">{rows.length ? rows.length + (rows.length === 1 ? ' video' : ' videos') : 'No matches. Try another topic.'}{all.some(v=>v.captionsUnavailable) && ' Some captions are temporarily unavailable.'}</p>
        <div className={s.grid}>{rows.map(({video: v, matches}) => {
          const first = matches[0];
          return <article key={v.id} className={s.card}>
            <Link href={watchPath(v.id, first?.startMs)}><a className={s.cover}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img loading="lazy" src={v.poster} alt="" />
              <span><Play size={16} fill="currentColor" />{videoTime(v.durationMs)}</span>
            </a></Link>
            <div className={s.copy}>
              <span className={s.kicker}>{v.contentId?.startsWith('blog:') ? 'Article' : v.href ? 'Project' : 'Introduction'}</span>
              <h2><Link href={watchPath(v.id, first?.startMs)}>{v.title}</Link></h2>
              {first ? matches.slice(0,3).map(m=><div key={m.startMs+m.source} className={s.hit}>
                <Link href={watchPath(v.id,m.startMs)+'&play=1'}><a>▶ {videoTime(m.startMs)} · {m.text}</a></Link>
              </div>) : <p>{v.summary || 'Meet Yuqi and explore the platform in one minute.'}</p>}
              {v.href && <Link href={v.href}><a>Read more <ArrowUpRight size={15}/></a></Link>}
            </div>
          </article>;
        })}</div>
      </>}
    </div>
  </main>;
}
