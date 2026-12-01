import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { parseArticleWorkflow } from '../lib/articleWorkflow.mjs';

const WorkflowDiagram = dynamic(() => import('./WorkflowDiagram'), { ssr: false });

export default function ArticleDiagrams({ articleRef, contentKey }) {
  const [diagrams, setDiagrams] = useState([]);
  useEffect(() => {
    const root = articleRef.current;
    if (!root) return undefined;
    const blocks = [...root.querySelectorAll('div.mermaid, pre.mermaid, pre > code.language-mermaid')]
      .map(node => node.tagName === 'CODE' ? node.parentElement : node);
    const mounted = [...new Set(blocks)].slice(0, 20).map((original, index) => {
      const source = original.textContent;
      const figure = original.closest('figure[data-workflow]');
      const raw = figure?.getAttribute('data-workflow');
      const workflow = parseArticleWorkflow(raw, source);
      const container = document.createElement('div');
      original.before(container);
      return { original, container, source, workflow, invalid: Boolean(raw && !workflow), index };
    });
    setDiagrams(mounted);
    return () => mounted.forEach(({ original, container }) => { original.hidden = false; container.remove(); });
  }, [articleRef, contentKey]);
  return diagrams.map(item => createPortal(
    <WorkflowDiagram source={item.source} workflow={item.workflow} invalid={item.invalid}
      onRendered={success => { item.original.hidden = success !== false; }} />,
    item.container, String(item.index),
  ));
}
