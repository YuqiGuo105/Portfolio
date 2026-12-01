const SCRIPT_ID = '__article_mermaid';
export const MERMAID_URL = 'https://cdn.jsdelivr.net/npm/mermaid@10.9.8/dist/mermaid.min.js';
let loading, queue = Promise.resolve(), sequence = 0;

export function loadMermaid() {
  if (window.mermaid?.render) return Promise.resolve(window.mermaid);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.id = SCRIPT_ID; script.src = MERMAID_URL; script.async = true;
    const fail = () => { clearTimeout(timer); script.remove(); loading = null; reject(Error('Diagram renderer unavailable')); };
    const timer = setTimeout(fail, 15000);
    script.onerror = fail;
    script.onload = () => { clearTimeout(timer); if (window.mermaid?.render) resolve(window.mermaid); else fail(); };
    document.head.appendChild(script);
  });
  return loading;
}

export function renderArticleDiagram(source, dark, illustrated = false) {
  const render = async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
      maxTextSize: 30000, maxEdges: 200, theme: dark ? 'dark' : 'neutral',
      fontFamily: 'Rubik, system-ui, sans-serif',
      themeVariables: { fontSize: '14px' },
      flowchart: { htmlLabels: false, useMaxWidth: true, ...(illustrated ? { padding: 42, nodeSpacing: 36, rankSpacing: 48, curve: 'basis' } : {}) },
      sequence: { useMaxWidth: true, mirrorActors: false },
      secure: ['securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering'] });
    return (await mermaid.render(`article-diagram-${++sequence}`, source)).svg;
  };
  // Mermaid's configuration is global; serialize renders across diagrams/themes.
  const pending = queue.then(render, render);
  queue = pending.catch(() => {});
  return pending;
}
