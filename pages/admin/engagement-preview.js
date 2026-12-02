import Head from 'next/head';
import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import ContentEngagement from '../../src/components/ContentEngagement';

export async function getServerSideProps({ req }) {
  if (process.env.NODE_ENV !== 'development' || process.env.VERCEL || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return { notFound: true };
  return { props: {} };
}
export default function EngagementPreview() {
  const [type, setType] = useState('PROJECT'), [dark, setDark] = useState(false), [pending, setPending] = useState([]), [reviewError, setReviewError] = useState('');
  const id = type === 'PROJECT' ? '8edf9020-39b6-4db4-83b3-43c459bef1cf' : 'df9bed8e-163b-41bb-82be-7f970eb7875d';
  useEffect(() => { document.body.classList.toggle('dark-skin', dark); return () => document.body.classList.remove('dark-skin'); }, [dark]);
  async function reviews() { const r = await fetch('/api/admin/content-comments?status=pending'); const data = await r.json(); if (!r.ok) throw Error(); setPending(data.comments); }
  async function approve(row) {
    setReviewError('');
    try { const r = await fetch('/api/admin/content-comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: row.id, status: 'approved', expected: row.status }) }); if (!r.ok) throw Error(); await reviews(); }
    catch { setReviewError('Review failed.'); }
  }
  return <div className={`engagement-preview ${dark ? 'dark' : ''}`}><Head><title>Article interactions | Local preview</title><meta name="robots" content="noindex,nofollow" /></Head>
    <header><span>Yuqi / Local preview</span><nav><button onClick={() => setType('PROJECT')} aria-pressed={type === 'PROJECT'}>Project</button><button onClick={() => setType('BLOG')} aria-pressed={type === 'BLOG'}>Article</button><button aria-label={dark ? 'Light mode' : 'Dark mode'} title={dark ? 'Light mode' : 'Dark mode'} onClick={() => setDark(value => !value)}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button></nav></header>
    <main><p className="eyebrow">{type === 'PROJECT' ? 'Backend / Event-driven systems' : 'Software development'}</p><h1>{type === 'PROJECT' ? 'Content Intelligence Platform' : 'GitHub Operations in Practice'}</h1>
      <p className="ending">{type === 'PROJECT' ? 'PostgreSQL owns the source of truth. Search and AI retrieval are independently rebuildable projections, connected through Kafka.' : 'Small changes, required checks and a clear recovery path keep delivery predictable. A release is complete only when its production behavior has been verified.'}</p>
      <ContentEngagement contentId={id} contentType={type} />
      <details className="local-review"><summary>Local comment review</summary><button onClick={() => { setReviewError(''); reviews().catch(() => setReviewError('Review could not be loaded.')); }}>Load pending comments</button>{reviewError && <p role="alert">{reviewError}</p>}{pending.map(row => <div key={row.id}><strong>{row.author_name}</strong><p>{row.body}</p><button onClick={() => approve(row)}>Approve comment</button></div>)}</details>
    </main><style jsx>{`
      .engagement-preview { min-height: 100vh; background: #f8f9f8; color: #253033; padding: 0 24px 60px; font-family: Arial, sans-serif; }
      .engagement-preview.dark { background: #141a1d; color: #f2f4f4; }
      header { max-width: 1000px; margin: auto; min-height: 86px; display: flex; gap: 16px; align-items: center; justify-content: space-between; border-bottom: 1px solid #8d989840; font-size: 14px; }
      nav { display: flex; gap: 8px; }
      button { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; height: auto; padding: 8px 12px; background: transparent; color: inherit; border: 1px solid #8d989860; border-radius: 6px; font: inherit; font-size: 14px; cursor: pointer; }
      button[aria-pressed=true] { border-color: currentColor; }
      .dark header button { color: #f2f4f4; }
      main { max-width: 800px; margin: 60px auto 0; }
      .eyebrow { color: #5f8075; font-size: 13px; margin-bottom: 12px; }
      h1 { color: inherit; font: 500 32px/1.25 Georgia, serif; letter-spacing: 0; margin: 0 0 24px; overflow-wrap: anywhere; }
      .ending { font-size: 17px; line-height: 1.8; margin-bottom: 0; color: inherit; }
      .local-review { margin-top: 60px; padding-top: 18px; border-top: 1px solid #8d989840; font-size: 13px; }
      .local-review summary { cursor: pointer; margin-bottom: 16px; }
      .local-review p { white-space: pre-wrap; overflow-wrap: anywhere; }
      .local-review > div { padding: 16px 0; }
      @media(max-width: 480px) { .engagement-preview { padding: 0 20px 36px; } header { align-items: flex-start; flex-direction: column; gap: 12px; padding: 18px 0; } main { margin-top: 32px; } h1 { font-size: 26px; } .ending { font-size: 16px; } }
    `}</style></div>;
}
