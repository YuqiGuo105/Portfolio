import { parseDocument, DomUtils } from 'htmlparser2';
import { workflowFigure } from './articleWorkflow.mjs';

export function applyWorkflowDraft(article, draft) {
  if (article !== draft.originalContent) throw new Error('Article changed since this draft was prepared. Refresh the draft before publishing.');
  const document = parseDocument(article, { withStartIndices: true, withEndIndices: true });
  const diagrams = DomUtils.findAll(node => ['div', 'pre'].includes(node.name)
    && (node.attribs?.class || '').split(/\s+/).includes('mermaid'), document.children);
  const first = diagrams[0];
  if (!first) throw new Error('Article diagram not found');
  if (draft.diagrams) {
    const indices = new Set();
    const replacements = draft.diagrams.map(item => {
      const node = diagrams[item.index];
      if (!node || indices.has(item.index) || node.parent?.attribs?.['data-workflow']
        || DomUtils.textContent(node).trim() !== item.originalSource) throw new Error('Workflow source changed');
      indices.add(item.index);
      return { start: node.startIndex, end: node.endIndex + 1, html: workflowFigure(item.originalSource, item.workflow) };
    });
    let result = article;
    for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
      result = result.slice(0, replacement.start) + replacement.html + result.slice(replacement.end);
    }
    for (const { from, to } of draft.textReplacements || []) {
      if (!from || result.split(from).length !== 2) throw new Error('Article text changed');
      result = result.replace(from, to);
    }
    return result;
  }
  const replacement = workflowFigure(DomUtils.textContent(first).trim(), draft.workflow);
  return article.slice(0, first.startIndex) + replacement + article.slice(first.endIndex + 1);
}
