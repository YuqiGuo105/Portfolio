import { useCallback, useEffect, useRef, useState } from 'react';
import { Heart, Lightbulb, MessageSquare, RefreshCw, Send, Smile, ThumbsUp } from 'lucide-react';
import styles from './ContentEngagement.module.css';

const REACTIONS = [
  { id: 'like', label: 'Like', Icon: ThumbsUp },
  { id: 'love', label: 'Love', Icon: Heart },
  { id: 'insightful', label: 'Insightful', Icon: Lightbulb },
  { id: 'smile', label: 'Made me smile', Icon: Smile },
];
const messageFor = code => code === 'rate_limited' ? 'A little too fast. Please try again in a minute.'
  : code === 'not_found' ? 'This content is no longer available.'
    : ['invalid_comment', 'comment_rejected'].includes(code) ? 'Please check your name and comment, then try again.'
      : 'Could not save your change. Please try again.';

export default function ContentEngagement(props) {
  return <Engagement key={`${props.contentType}:${props.contentId}`} {...props} />;
}
function Engagement({ contentType, contentId }) {
  const root = useRef(null), mounted = useRef(true), request = useRef(null), commentRequest = useRef(null);
  const [data, setData] = useState(null), [loading, setLoading] = useState(false), [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(''), [notice, setNotice] = useState(''), [failure, setFailure] = useState('');
  const [draft, setDraft] = useState({ name: '', body: '', website: '' });
  const endpoint = `/api/content-engagement?type=${encodeURIComponent(contentType)}&id=${encodeURIComponent(contentId)}`;
  const load = useCallback(async (cursor = null) => {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setLoadError('');
    try {
      const response = await fetch(endpoint + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''), { signal: controller.signal, credentials: 'same-origin' });
      if (!response.ok) throw Error();
      const next = await response.json();
      if (!controller.signal.aborted && mounted.current) setData(old => ({ ...next, comments: cursor ? [...(old?.comments || []), ...next.comments.filter(c => !old?.comments.some(existing => existing.id === c.id))] : next.comments }));
    } catch (error) {
      if (error.name !== 'AbortError' && mounted.current) setLoadError('Comments and reactions could not be loaded.');
    } finally { if (mounted.current && !controller.signal.aborted) setLoading(false); }
  }, [endpoint]);
  useEffect(() => {
    mounted.current = true;
    let observer;
    if (typeof IntersectionObserver === 'undefined') load();
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); load(); }
      }, { rootMargin: '240px' });
      observer.observe(root.current);
    }
    return () => { mounted.current = false; observer?.disconnect(); request.current?.abort(); };
  }, [load]);
  async function mutate(method, payload) {
    const response = await fetch(endpoint, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const result = await response.json();
    if (!response.ok) throw Error(messageFor(result.error));
    return result;
  }
  async function react(reaction) {
    if (busy || !data || loading) return;
    setBusy(reaction); setFailure(''); setNotice('');
    try {
      const next = await mutate('PUT', { reaction, active: !data.mine.includes(reaction) });
      if (mounted.current) setData(old => ({ ...old, ...next }));
    } catch (error) { if (mounted.current) setFailure(error.message); }
    finally { if (mounted.current) setBusy(''); }
  }
  async function submit(event) {
    event.preventDefault(); if (busy || !data) return;
    const name = draft.name.trim(), body = draft.body.trim();
    if (!name || !body) { setFailure('Please add your name and comment.'); return; }
    const signature = JSON.stringify({ name, body });
    if (commentRequest.current?.signature !== signature) commentRequest.current = { signature, id: crypto.randomUUID() };
    setBusy('comment'); setFailure(''); setNotice('');
    try {
      const result = await mutate('POST', { name, body, website: draft.website, requestId: commentRequest.current.id });
      if (mounted.current) {
        setDraft({ name: '', body: '', website: '' }); commentRequest.current = null;
        setNotice(result.status === 'approved' ? 'Your comment is published.' : 'Thank you. Your comment is waiting for review.');
      }
    } catch (error) { if (mounted.current) setFailure(error.message); }
    finally { if (mounted.current) setBusy(''); }
  }
  return <section ref={root} id="comments" className={`${styles.root} comments-section`} aria-label="Comments and reactions" data-content-engagement>
    <div className={styles.reactions} role="group" aria-label="React to this content">
      {REACTIONS.map(({ id, label, Icon }) => <button key={id} type="button" className={styles.reaction}
        data-kind={id} aria-label={label} title={label} aria-pressed={Boolean(data?.mine.includes(id))}
        aria-busy={busy === id} disabled={!data || Boolean(busy) || loading} onClick={() => react(id)}>
        <Icon size={19} strokeWidth={1.8} aria-hidden="true" /><span>{data ? data.counts[id] || 0 : '\u2013'}</span>
        <span className={styles.tooltip} aria-hidden="true">{label}</span>
      </button>)}
    </div>
    <div className={styles.heading}><h2>Comments</h2>{data && <span className={styles.total}>{data.commentCount}</span>}<MessageSquare size={19} aria-hidden="true" /></div>
    {loadError && <div className={styles.error} role="alert">{loadError}<button type="button" onClick={() => load()} disabled={loading}><RefreshCw size={15} aria-hidden="true" /> Retry</button></div>}
    <form className={styles.form} onSubmit={submit} aria-label="Add a comment">
      <label className={styles.srOnly} htmlFor={`comment-${contentType}-${contentId}`}>Comment</label>
      <textarea id={`comment-${contentType}-${contentId}`} placeholder="Add a comment..." required maxLength={4000} rows={4} value={draft.body}
        onChange={event => setDraft(old => ({ ...old, body: event.target.value }))} disabled={busy === 'comment'} />
      <label className={styles.srOnly} htmlFor={`name-${contentType}-${contentId}`}>Name</label>
      <input id={`name-${contentType}-${contentId}`} placeholder="Name" autoComplete="name" required maxLength={80} value={draft.name}
        onChange={event => setDraft(old => ({ ...old, name: event.target.value }))} disabled={busy === 'comment'} />
      <div className={styles.honeypot} aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={draft.website} onChange={event => setDraft(old => ({ ...old, website: event.target.value }))} /></label></div>
      <div className={styles.formFooter}><p>Be kind. Comments are reviewed before appearing.</p><button type="submit" className={styles.post} disabled={!data || Boolean(busy)}><Send size={16} aria-hidden="true" />{busy === 'comment' ? 'Posting...' : 'Post'}</button></div>
    </form>
    <div className={styles.status} aria-live="polite">{notice}</div>
    {failure && <p role="alert" className={styles.error}>{failure}</p>}
    {loading && !data ? <p className={styles.empty} role="status">Loading comments...</p>
      : data && data.comments.length === 0 ? <p className={styles.empty}>No comments yet. Start the conversation.</p>
        : <ul className={styles.comments}>{data?.comments.map(comment => <li key={comment.id}>
          <div className={styles.commentHeader}><span className={styles.avatar} aria-hidden="true">{comment.author_name.slice(0, 1).toUpperCase()}</span><strong>{comment.author_name}</strong><time dateTime={comment.created_at}>{new Date(comment.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</time></div>
          <p>{comment.body}</p>
        </li>)}</ul>}
    {data?.nextCursor && <button type="button" className={styles.more} disabled={loading || Boolean(busy)} onClick={() => load(data.nextCursor)}>{loading ? 'Loading...' : 'More comments'}</button>}
  </section>;
}
