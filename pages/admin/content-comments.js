import { useEffect, useState } from 'react';
import { Check, ExternalLink, RefreshCw, X } from 'lucide-react';
import AdminLayout from '../../src/components/admin/AdminLayout';
import { DataState, PageHeader, adminStyles as ui } from '../../src/components/admin/AdminUI';
import { adminApi } from '../../src/lib/adminApi';
import styles from '../../src/components/ContentEngagement.module.css';

export default function ContentComments() {
  const [status, setStatus] = useState('pending'), [rows, setRows] = useState([]), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [busy, setBusy] = useState(''), [refresh, setRefresh] = useState(0);
  const [cursor, setCursor] = useState(''), [nextCursor, setNextCursor] = useState(null);
  function reload() { setCursor(''); setRefresh(n => n + 1); }
  useEffect(() => {
    let active = true;
    setLoading(true); setError(''); if (!cursor) setRows([]);
    adminApi.contentComments.list(status, cursor).then(data => { if (active) {
      setRows(old => cursor ? [...old, ...data.comments.filter(row => !old.some(item => item.id === row.id))] : data.comments);
      setNextCursor(data.nextCursor);
    } })
      .catch(() => { if (active) setError('Comments could not be loaded. Check that the content engagement migration is installed.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [status, refresh, cursor]);
  async function review(row, next) {
    setBusy(row.id); setError('');
    try { await adminApi.contentComments.review(row.id, next, row.status); reload(); }
    catch { setError('The comment could not be updated, or another reviewer changed it. Refresh and try again.'); }
    finally { setBusy(''); }
  }
  return <AdminLayout><div className={ui.page}>
    <PageHeader title="Content comments" actions={<button className={ui.buttonSecondary} disabled={loading || Boolean(busy)} onClick={reload}><RefreshCw size={16} /> Refresh</button>} />
    <div className={ui.toolbar}><div className={ui.segmented} role="tablist" aria-label="Comment status">
      {['pending', 'approved', 'rejected'].map(value => <button key={value} role="tab" disabled={Boolean(busy)} aria-selected={status === value} className={`${ui.segment} ${status === value ? ui.segmentActive : ''}`} onClick={() => { setCursor(''); setStatus(value); }}>{value === 'pending' ? 'Waiting for review' : value === 'approved' ? 'Published' : 'Hidden'}</button>)}
    </div></div>
    {error && <div className={ui.errorBanner} role="alert">{error}</div>}
    <DataState loading={loading && !rows.length} error={error && !rows.length ? error : ''} empty={!loading && !error && !rows.length} onRetry={reload}>
      <div className={styles.reviewList}>{rows.map(row => <article key={row.id} className={styles.reviewRow}>
        <div className={styles.reviewMeta}><strong>{row.author_name}</strong><time>{new Date(row.created_at).toLocaleString()}</time>
          <a href={`/${row.content_type === 'PROJECT' ? 'work-single' : 'blog-single'}/${row.content_id}#comments`} target="_blank" rel="noreferrer">{row.content_type === 'PROJECT' ? 'Project' : 'Article'}<ExternalLink size={14} /></a></div>
        <p>{row.body}</p><div className={ui.contentActions}>
          {row.status !== 'approved' && <button className={ui.buttonPrimary} disabled={loading || Boolean(busy)} onClick={() => review(row, 'approved')}><Check size={15} /> Approve</button>}
          {row.status !== 'rejected' && <button className={ui.buttonSecondary} disabled={loading || Boolean(busy)} onClick={() => review(row, 'rejected')}><X size={15} />{row.status === 'approved' ? 'Hide' : 'Reject'}</button>}
        </div>
      </article>)}</div>
    </DataState>
    {nextCursor && <button className={ui.buttonSecondary} disabled={loading || Boolean(busy)} onClick={() => { if (cursor === nextCursor) setRefresh(n => n + 1); else setCursor(nextCursor); }}>{loading ? 'Loading...' : 'More comments'}</button>}
  </div></AdminLayout>;
}
