const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const ids = value => Array.isArray(value) && value.length <= 20 && value.every(id => typeof id === 'string' && ID.test(id));
const COMPONENT_KINDS = new Set(['client', 'service', 'database', 'stream', 'queue', 'worker', 'search', 'ai', 'email', 'document', 'policy', 'cache']);
const SHAPES = new Set(['rounded', 'cylinder', 'horizontal-cylinder', 'diamond']);

function parseOverview(value) {
  if (!text(value.title, 160) || !text(value.summary, 1200)
    || !Array.isArray(value.components) || !value.components.length || value.components.length > 80
    || !Array.isArray(value.connections) || value.connections.length > 160
    || (value.direction !== undefined && !['LR', 'TB'].includes(value.direction))) return null;
  const seen = new Set();
  const components = value.components.map(item => {
    if (!ID.test(item.id || '') || seen.has(item.id) || !COMPONENT_KINDS.has(item.kind)
      || !text(item.label, 100) || !text(item.description, 1200)
      || (item.shape !== undefined && !SHAPES.has(item.shape))) throw Error('Invalid component');
    seen.add(item.id);
    return { id: item.id, kind: item.kind, label: item.label.trim(), description: item.description.trim(),
      shape: item.shape || (['stream', 'queue'].includes(item.kind) ? 'horizontal-cylinder'
        : ['database', 'cache'].includes(item.kind) ? 'cylinder' : 'rounded') };
  });
  const edgeIds = new Set();
  const connections = value.connections.map(edge => {
    const key = `${edge.from}:${edge.to}`;
    if (!seen.has(edge.from) || !seen.has(edge.to) || edgeIds.has(key)
      || (edge.label !== undefined && !text(edge.label, 80))) throw Error('Invalid connection');
    edgeIds.add(key);
    return { from: edge.from, to: edge.to, ...(edge.label ? { label: edge.label.trim() } : {}) };
  });
  let paths = [];
  if (value.paths !== undefined) {
    const legacy = parseArticleWorkflow(JSON.stringify({ version: 1, title: value.title, paths: value.paths }), 'flowchart TB');
    if (!legacy) throw Error('Invalid paths');
    paths = legacy.paths;
    for (const path of paths) for (const step of path.steps) {
      if (step.nodes.some(id => !seen.has(id)) || step.edges.some(edge => !edgeIds.has(`${edge.from}:${edge.to}`))) throw Error('Invalid step reference');
    }
  }
  return { version: 2, kind: 'flowchart', title: value.title.trim(), summary: value.summary.trim(),
    direction: value.direction || 'TB', components, connections, ...(paths.length ? { paths } : {}) };
}

// Generate Mermaid from validated article data on the server and in the renderer.
// Entities keep labels as text, never Mermaid statements or HTML.
const mermaidText = value => value.replace(/[&<>"#\n\r]/g, char => `#${char.charCodeAt(0)};`);
export function overviewSource(workflow) {
  const shapes = { rounded: ['(', ')'], cylinder: ['[(', ')]'], 'horizontal-cylinder': ['([', '])'], diamond: ['{', '}'] };
  return [`flowchart ${workflow.direction}`, ...workflow.components.map(item => {
    const [open, close] = shapes[item.shape];
    return `  ${item.id}${open}"${mermaidText(item.label)}"${close}`;
  }), ...workflow.connections.map(edge => `  ${edge.from} -->${edge.label ? `|"${mermaidText(edge.label)}"|` : ''} ${edge.to}`)].join('\n');
}

export function diagramKind(source) {
  if (typeof source !== 'string' || source.length > 30000) return null;
  // Article data cannot change renderer configuration or enable callbacks.
  if (/%%\s*\{|^\s*---|^\s*(click|linkStyle|classDef|style)\b/m.test(source)) return null;
  const first = source.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('%%')) || '';
  if (/^(flowchart|graph)\s+(LR|RL|TB|TD|BT)\b/.test(first)) return 'flowchart';
  if (/^sequenceDiagram\b/.test(first)) return 'sequence';
  return null;
}

// Business-specific topology and descriptions belong to the article, not the UI.
export function parseArticleWorkflow(raw, source) {
  if (typeof raw !== 'string' || raw.length > 24000) return null;
  try {
    const value = JSON.parse(raw), kind = diagramKind(source);
    if (value.version === 2) return parseOverview(value);
    if (!kind || value.version !== 1 || !text(value.title, 160)
      || !Array.isArray(value.paths) || !value.paths.length || value.paths.length > 8) return null;
    const seen = new Set();
    const paths = value.paths.map(path => {
      if (!ID.test(path.id || '') || seen.has(path.id) || !text(path.label, 100)
        || !Array.isArray(path.steps) || !path.steps.length || path.steps.length > 40) throw Error('Invalid path');
      seen.add(path.id);
      return { id: path.id, label: path.label.trim(), steps: path.steps.map(step => {
        if (!text(step.title, 120) || !text(step.description, 1200)) throw Error('Invalid step');
        if (kind === 'flowchart') {
          if (!ids(step.nodes) || !step.nodes.length || !Array.isArray(step.edges || []) || (step.edges || []).length > 20) throw Error('Invalid nodes');
          const edges = (step.edges || []).map(edge => {
            if (!ID.test(edge.from || '') || !ID.test(edge.to || '')) throw Error('Invalid edge');
            return { from: edge.from, to: edge.to };
          });
          return { title: step.title.trim(), description: step.description.trim(), nodes: [...new Set(step.nodes)], edges };
        }
        if (!Array.isArray(step.messages) || !step.messages.length || step.messages.length > 20
          || !step.messages.every(index => Number.isInteger(index) && index >= 0 && index < 200)) throw Error('Invalid messages');
        return { title: step.title.trim(), description: step.description.trim(), messages: [...new Set(step.messages)] };
      }) };
    });
    if (value.defaultPath && !seen.has(value.defaultPath)) return null;
    const components = [];
    if (value.components !== undefined) {
      if (!Array.isArray(value.components) || value.components.length > 80
        || (kind !== 'flowchart' && value.components.length > 0)) return null;
      const componentIds = new Set();
      for (const component of value.components) {
        if (!ID.test(component.id || '') || !COMPONENT_KINDS.has(component.kind) || componentIds.has(component.id)) return null;
        componentIds.add(component.id);
        components.push({ id: component.id, kind: component.kind });
      }
    }
    return { version: 1, kind, title: value.title.trim(), defaultPath: value.defaultPath || paths[0].id, paths, components };
  } catch { return null; }
}

export const escapeArticleText = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function workflowFigure(source, config) {
  const workflow = parseArticleWorkflow(JSON.stringify(config), source);
  if (!workflow) throw new Error('Invalid article workflow');
  const diagram = workflow.version === 2 ? overviewSource(workflow) : source;
  return `<figure class="workflow-diagram" data-workflow="${escapeArticleText(JSON.stringify(workflow))}"><div class="mermaid">${escapeArticleText(diagram)}</div><figcaption>${escapeArticleText(workflow.title)}</figcaption></figure>`;
}

export function overviewComponents(workflow) {
  if (!workflow) return [];
  if (workflow.version === 2) return workflow.components;
  return workflow.components.map(component => ({ ...component,
    description: [...new Set(workflow.paths.flatMap(path => path.steps)
      .filter(step => step.nodes?.includes(component.id)).map(step => step.description))].join(' '),
  }));
}

// Mermaid appends a numeric render index; a prefix alone confuses A with A-B.
export function workflowNode(nodes, id) {
  const prefix = `flowchart-${id}-`;
  return nodes.find(node => node.id.startsWith(prefix) && /^\d+$/.test(node.id.slice(prefix.length)));
}

// Mermaid renders the graph; this only binds authored node/edge IDs to its SVG.
export function workflowTargets(svg, workflow) {
  const nodes = [...svg.querySelectorAll('.node')];
  const edges = [...svg.querySelectorAll('.flowchart-link')];
  const messages = [...svg.querySelectorAll('.messageLine0, .messageLine1')];
  const labels = [...svg.querySelectorAll('.messageText')];
  for (const component of workflow.components || []) {
    if (!workflowNode(nodes, component.id)) throw Error('Component not found');
  }
  const map = new Map();
  for (const path of workflow.paths) {
    const steps = path.steps.map(step => {
      const targets = [];
      if (workflow.kind === 'sequence') {
        for (const index of step.messages) {
          if (!messages[index]) throw Error('Message not found');
          targets.push(messages[index]);
          if (labels[index]) targets.push(labels[index]);
        }
      } else {
        for (const id of step.nodes) {
          const node = workflowNode(nodes, id);
          if (!node) throw Error('Node not found');
          targets.push(node);
        }
        for (const edge of step.edges) {
          const found = edges.filter(el => el.classList.contains(`LS-${edge.from}`) && el.classList.contains(`LE-${edge.to}`));
          if (!found.length) throw Error('Edge not found');
          targets.push(...found);
        }
      }
      return targets;
    });
    map.set(path.id, steps);
  }
  return map;
}
