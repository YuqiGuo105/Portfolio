import Head from 'next/head';
import { useEffect, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import ArticleDiagrams from '../../src/components/ArticleDiagrams';

export async function getServerSideProps({ req, res, query }) {
  if (process.env.NODE_ENV !== 'development' || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')
    || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return { notFound: true };
  res.setHeader('Cache-Control', 'no-store');
  const { readFile } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const { applyWorkflowDraft } = await import('../../src/lib/articleWorkflowDraft.mjs');
  const { workflowFigure } = await import('../../src/lib/articleWorkflow.mjs');
  const { sanitizeArticle } = await import('../../src/lib/sanitizeHtml');
  const [draft] = JSON.parse(await readFile(resolve(process.cwd(), 'docs/content-drafts/platform-workflows.json'), 'utf8'));
  const index = Number(query.diagram || 0);
  const item = draft.diagrams.find(entry => entry.index === index) || draft.diagrams[0];
  const content = query.full === '1' ? applyWorkflowDraft(draft.originalContent, draft)
    : query.legacy === '1' ? `<div class="mermaid">${item.originalSource.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`
      : workflowFigure(item.originalSource, item.workflow);
  return { props: { content: sanitizeArticle(content), choices: draft.diagrams.map(entry => ({ index: entry.index, title: entry.workflow.title })) } };
}

export default function WorkflowReview({ content, choices }) {
  const article = useRef(null), [dark, setDark] = useState(false);
  useEffect(() => {
    const previous = document.body.classList.contains('dark-skin');
    const previousLight = document.body.classList.contains('light-skin');
    document.body.classList.toggle('dark-skin', dark);
    document.body.classList.toggle('light-skin', !dark);
    return () => { document.body.classList.toggle('dark-skin', previous); document.body.classList.toggle('light-skin', previousLight); };
  }, [dark]);
  return <main className="review">
    <Head><title>Workflow review</title><meta name="robots" content="noindex,nofollow" /></Head>
    <header><h1>Portfolio Platform</h1><button type="button" aria-label={dark ? 'Light theme' : 'Dark theme'} title={dark ? 'Light theme' : 'Dark theme'} onClick={() => setDark(value => !value)}>{dark ? <Sun size={20} /> : <Moon size={20} />}</button></header>
    <nav aria-label="Diagrams">{choices.map(item => <a key={item.index} href={`?diagram=${item.index}`}>{item.title}</a>)}</nav>
    <article ref={article} dangerouslySetInnerHTML={{ __html: content }} />
    <ArticleDiagrams articleRef={article} contentKey={content} />
    <style jsx>{`
      .review { max-width: 1120px; margin: auto; padding: 24px 20px 60px; color: #24373e; }
      :global(.dark-skin) .review { color: #e1eeeb; }
      header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
      h1 { font: 600 24px/1.4 system-ui; letter-spacing: 0; }
      header button { width: 44px; height: 44px; padding: 0; display: grid; place-items: center; background: transparent; color: inherit; border: 1px solid #718c8b; border-radius: 5px; }
      nav { display: flex; flex-wrap: wrap; gap: 10px 20px; }
      nav a { color: inherit; font: 13px/1.5 system-ui; }
      article :global(figure) { margin: 0; }
      article :global(.mermaid) { white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.5 monospace; }
      article :global(img) { max-width: 100%; }
    `}</style>
  </main>;
}
