import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, RefreshCw, ZoomIn, ZoomOut, Scan, Network, Maximize, Minimize, X, Play, Pause, RotateCcw } from 'lucide-react';
import { sanitizeDiagram } from '../lib/sanitizeDiagram.mjs';
import DiagramIcon from './DiagramIcon';
import { overviewComponents, overviewSource, workflowNode, workflowTargets } from '../lib/articleWorkflow.mjs';
import { decorateWorkflowShape } from '../lib/workflowNodeShape.mjs';
import { renderArticleDiagram } from '../lib/mermaidRenderer.mjs';
import { frameWorkflow, workflowBounds, workflowStageHeight, zoomWorkflow } from '../lib/workflowViewport.mjs';
import styles from './WorkflowDiagram.module.css';

export default function WorkflowDiagram({ source, workflow, invalid = false, onRendered }) {
  const root = useRef(null), stage = useRef(null), callback = useRef(onRendered);
  const bounds = useRef(null), drag = useRef(null), targets = useRef(null);
  const zoomRef = useRef(1), suppressClick = useRef(false);
  callback.current = onRendered;
  const [near, setNear] = useState(false), [ready, setReady] = useState(false);
  const [dark, setDark] = useState(false), [retry, setRetry] = useState(0), [error, setError] = useState('');
  const [zoom, setZoom] = useState(1), [revision, setRevision] = useState(0);
  const [decorations, setDecorations] = useState([]), [selected, setSelected] = useState(null);
  const [fullscreen, setFullscreen] = useState(false), [canFullscreen, setCanFullscreen] = useState(false);
  const [pathId, setPathId] = useState(''), [stepIndex, setStepIndex] = useState(0), [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const path = workflow?.paths?.find(item => item.id === pathId);
  const controlsPath = path || workflow?.paths?.find(item => item.id === workflow.defaultPath) || workflow?.paths?.[0];
  const step = path?.steps[stepIndex];
  const component = decorations.find(item => item.id === selected);
  const connections = workflow?.connections || [];
  const incoming = connections.filter(edge => edge.to === selected);
  const outgoing = connections.filter(edge => edge.from === selected);

  useEffect(() => {
    const theme = () => setDark(document.body.classList.contains('dark-skin'));
    theme();
    const mutation = new MutationObserver(theme);
    mutation.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const prefetch = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setNear(true); prefetch.disconnect(); }
    }, { rootMargin: '400px' });
    prefetch.observe(root.current);
    const visibility = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)));
    visibility.observe(stage.current);
    setCanFullscreen(Boolean(document.fullscreenEnabled));
    const changed = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', changed);
    const pause = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener('visibilitychange', pause);
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const updateMotion = () => { setReducedMotion(Boolean(motion?.matches)); if (motion?.matches) setPlaying(false); };
    updateMotion(); motion?.addEventListener?.('change', updateMotion);
    return () => { mutation.disconnect(); prefetch.disconnect(); visibility.disconnect(); document.removeEventListener('fullscreenchange', changed); document.removeEventListener('visibilitychange', pause); motion?.removeEventListener?.('change', updateMotion); };
  }, []);
  useEffect(() => { setSelected(null); setZoom(1); setPathId(''); setStepIndex(0); setPlaying(false); }, [source, workflow]);

  useEffect(() => {
    if (!near) return undefined;
    let cancelled = false;
    setReady(false); setError(''); setDecorations([]); setPlaying(false); targets.current = null;
    renderArticleDiagram(workflow?.version === 2 ? overviewSource(workflow) : source, dark, Boolean(workflow?.components?.length)).then(svg => {
      if (cancelled || !stage.current) return;
      stage.current.replaceChildren(sanitizeDiagram(svg));
      const element = stage.current.querySelector('svg');
      if (!element) throw Error('Empty diagram');
      element.setAttribute('role', workflow?.components?.length ? 'group' : 'img');
      element.setAttribute('aria-label', workflow?.title || 'Article diagram');
      const [x, y, width, height] = (element.getAttribute('viewBox') || '0 0 800 400').split(/\s+/).map(Number);
      bounds.current = { x, y, width, height };
      element.removeAttribute('height'); element.removeAttribute('width');
      const nodes = [...element.querySelectorAll('.node')], authored = overviewComponents(workflow);
      if (workflow?.paths?.length) {
        try { targets.current = workflowTargets(element, workflow); }
        catch { setError('The diagram is available, but its workflow references need updating.'); }
      }
      const missing = authored.some(item => !workflowNode(nodes, item.id));
      if (missing) setError('The diagram is available, but its component references need updating.');
      setDecorations(missing ? [] : authored.map(item => {
        const node = workflowNode(nodes, item.id);
        const label = node.querySelector('.label');
        const title = item.label || label?.textContent?.trim() || item.id;
        node.setAttribute('data-component-kind', item.kind); node.setAttribute('data-node-id', item.id);
        node.setAttribute('role', 'button'); node.setAttribute('tabindex', '0');
        node.setAttribute('aria-label', title); node.setAttribute('aria-pressed', 'false');
        decorateWorkflowShape(node, item);
        if (label) label.setAttribute('transform', `${label.getAttribute('transform') || ''} translate(0,14)`);
        return { ...item, label: title, node };
      }));
      setRevision(value => value + 1); setReady(true); callback.current?.();
    }).catch(() => {
      if (!cancelled) { callback.current?.(false); setError('The diagram could not load. The original source is preserved below.'); }
    });
    return () => { cancelled = true; };
  }, [source, workflow, dark, near, retry]);

  useEffect(() => {
    if (!ready) return;
    stage.current.querySelectorAll('[data-node-id]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.nodeId === selected)));
    stage.current.querySelectorAll('.flowchart-link').forEach(edge => {
      edge.toggleAttribute('data-connected', Boolean(selected && (edge.classList.contains(`LS-${selected}`) || edge.classList.contains(`LE-${selected}`))));
    });
  }, [selected, ready, revision]);
  useEffect(() => {
    if (!ready) return;
    stage.current.querySelectorAll('[data-step-active]').forEach(node => node.removeAttribute('data-step-active'));
    targets.current?.get(pathId)?.[stepIndex]?.forEach(node => node.setAttribute('data-step-active', 'true'));
  }, [pathId, stepIndex, ready, revision]);
  useEffect(() => { if (!visible) setPlaying(false); }, [visible]);
  useEffect(() => {
    if (!playing || !ready || !path || !visible || document.hidden) return undefined;
    if (reducedMotion) { setPlaying(false); return undefined; }
    if (stepIndex >= path.steps.length - 1) { setPlaying(false); return undefined; }
    const timer = setTimeout(() => setStepIndex(value => value + 1), 2000);
    return () => clearTimeout(timer);
  }, [playing, ready, path, stepIndex, visible, reducedMotion]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => {
    const svg = stage.current?.querySelector('svg');
    if (!ready || !svg || !bounds.current) return undefined;
    const fit = () => {
      const width = stage.current.clientWidth || 800;
      const active = targets.current?.get(pathId)?.[stepIndex];
      const framing = active ? workflowBounds(svg, active) || bounds.current : bounds.current;
      const height = workflowStageHeight(width, window.innerHeight);
      stage.current.style.height = `${height}px`;
      svg.setAttribute('viewBox', frameWorkflow(framing, {
        width, height: stage.current.clientHeight || height,
      }, zoomRef.current));
    };
    fit();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    observer?.observe(stage.current);
    window.addEventListener('resize', fit);
    return () => { observer?.disconnect(); window.removeEventListener('resize', fit); };
  }, [ready, revision, fullscreen, pathId, stepIndex]);

  const selectNode = event => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    const node = event.target.closest?.('[data-node-id]');
    if (node) { setSelected(node.dataset.nodeId); setPlaying(false); }
    else {
      const link = event.target.closest?.('[data-diagram-link]');
      if (link) document.getElementById(link.dataset.diagramLink)?.scrollIntoView({ block: 'start' });
    }
  };
  const beginDrag = event => {
    drag.current = null; suppressClick.current = false;
    if ((zoom <= 1 && !path) || event.button !== 0 || event.isPrimary === false) return;
    const svg = stage.current.querySelector('svg'), matrix = svg?.getScreenCTM?.();
    if (matrix) drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, matrix, svg,
      view: svg.getAttribute('viewBox').split(/\s+/).map(Number) };
  };
  const pan = event => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !event.buttons) return;
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (Math.abs(dx) + Math.abs(dy) < 4) return;
    suppressClick.current = true; setPlaying(false); stage.current.setPointerCapture?.(event.pointerId);
    const [x, y, width, height] = current.view;
    current.svg.setAttribute('viewBox', `${x - dx / current.matrix.a} ${y - dy / current.matrix.d} ${width} ${height}`);
  };
  const endDrag = event => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (stage.current?.hasPointerCapture?.(event.pointerId)) stage.current.releasePointerCapture(event.pointerId);
    drag.current = null;
  };
  const changeZoom = next => {
    const svg = stage.current?.querySelector('svg');
    if (!svg || !ready) return;
    svg.setAttribute('viewBox', zoomWorkflow(svg.getAttribute('viewBox'), zoomRef.current, next));
    zoomRef.current = next; setZoom(next); setPlaying(false);
  };
  const toggleFullscreen = async () => {
    try { if (fullscreen) await document.exitFullscreen(); else await root.current.requestFullscreen(); }
    catch { setError('Full screen is unavailable in this browser.'); }
  };
  const neighbor = (edge, id) => <button key={`${edge.from}-${edge.to}`} type="button" onClick={() => setSelected(id)}>
    {decorations.find(item => item.id === id)?.label || id}<ArrowRight size={14} aria-hidden="true" />
  </button>;
  const move = next => { setStepIndex(next); setSelected(null); setPlaying(false); setZoom(1); zoomRef.current = 1; drag.current = null; };
  const showOverview = () => { setPathId(''); move(0); setRevision(value => value + 1); };
  const selectStep = next => { setPathId(controlsPath.id); move(next); };
  const togglePlayback = () => {
    if (playing) { setPlaying(false); return; }
    selectStep(!path || stepIndex === controlsPath.steps.length - 1 ? 0 : stepIndex);
    setRevision(value => value + 1); setPlaying(true);
  };

  return <section className={styles.root} ref={root} data-article-diagram data-workflow-ready={ready || undefined}>
    <header className={styles.header}>
      <div><span className={styles.eyebrow}><Network size={14} aria-hidden="true" />Architecture / Overview</span>
        <h3>{workflow?.title || 'System diagram'}</h3></div>
      <div className={styles.tools}>
        <button type="button" title="Zoom out" aria-label="Zoom out" disabled={!ready || zoom <= 1} onClick={() => changeZoom(Math.max(1, zoom - .25))}><ZoomOut size={18} /></button>
        <output className={styles.zoomLevel} aria-label="Zoom level">{Math.round(zoom * 100)}%</output>
        <button type="button" title="Zoom in" aria-label="Zoom in" disabled={!ready || zoom >= 4} onClick={() => changeZoom(Math.min(4, zoom + .25))}><ZoomIn size={18} /></button>
        <button type="button" title="Fit entire diagram" aria-label="Fit diagram" disabled={!ready} onClick={showOverview}><Scan size={18} /></button>
        {canFullscreen && <button type="button" title={fullscreen ? 'Exit full screen' : 'Full screen'} aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={toggleFullscreen}>{fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}</button>}
      </div>
    </header>
    {ready && targets.current && <><div className={styles.playback}>
      <select aria-label="Workflow view" value={pathId} onChange={event => { setPathId(event.target.value); move(0); }}>
        <option value="">Overview</option>
        {workflow.paths.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <span className={styles.stepCount}>{path ? `${stepIndex + 1} / ${path.steps.length}` : `${controlsPath.steps.length} steps`}</span>
        <div className={styles.tools}>
          <button type="button" title="Previous step" aria-label="Previous step" disabled={!path || stepIndex === 0} onClick={() => move(stepIndex - 1)}><ArrowLeft size={17} /></button>
          <button type="button" disabled={reducedMotion} title={reducedMotion ? 'Automatic playback is disabled by reduced motion' : playing ? 'Pause workflow' : 'Play workflow'} aria-label={playing ? 'Pause workflow' : 'Play workflow'} onClick={togglePlayback}>{playing ? <Pause size={17} /> : <Play size={17} />}</button>
          <button type="button" title="Next step" aria-label="Next step" disabled={Boolean(path && stepIndex === path.steps.length - 1)} onClick={() => selectStep(path ? stepIndex + 1 : 0)}><ArrowRight size={17} /></button>
          <button type="button" disabled={reducedMotion} title={reducedMotion ? 'Automatic playback is disabled by reduced motion' : 'Replay from start'} aria-label="Replay from start" onClick={() => { selectStep(0); setRevision(value => value + 1); setPlaying(true); }}><RotateCcw size={17} /></button>
        </div>
    </div><nav className={styles.steps} aria-label="Workflow steps">
      <button type="button" aria-pressed={!path} onClick={showOverview}>Overview</button>
      {controlsPath.steps.map((item, index) => <button key={`${controlsPath.id}-${index}`} type="button"
        aria-label={`Step ${index + 1}: ${item.title}`} aria-pressed={Boolean(path && stepIndex === index)}
        onClick={() => selectStep(index)}><span>{index + 1}</span>{item.title}</button>)}
    </nav></>}
    {step && <div className={styles.stepDetail} aria-live={playing ? 'off' : 'polite'}><strong>{step.title}</strong><p>{step.description}</p></div>}
    <div className={styles.canvas}>
      <div className={styles.canvasMeta} aria-hidden="true"><span>{path ? `Step ${stepIndex + 1}` : 'Overview'}</span><span>{workflow?.components?.length ? `${workflow.components.length} components` : 'Architecture'}</span></div>
      <div ref={stage} className={styles.diagram} data-view={path ? 'step' : 'overview'} data-zoomed={zoom > 1 || undefined}
        data-pannable={zoom > 1 || Boolean(path) || undefined} data-playing={playing && visible && !reducedMotion || undefined}
        data-illustrated={Boolean(workflow?.components?.length) || undefined}
        onClick={selectNode} onPointerDown={beginDrag} onPointerMove={pan} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onKeyDown={event => {
          if (event.key === 'Escape') setSelected(null);
          if (['Enter', ' '].includes(event.key) && event.target.closest?.('[data-node-id], [data-diagram-link]')) { event.preventDefault(); drag.current = null; suppressClick.current = false; selectNode(event); }
        }} aria-label="Workflow diagram" />
      {decorations.map(item => createPortal(<g className={styles.nodeIcon} transform="translate(-12,-24)">
        <DiagramIcon kind={item.kind} width={24} height={24} />
      </g>, item.node, `${revision}-${item.node.id}`))}
    </div>
    {!ready && !error && <p className={styles.status} role="status">Loading diagram...</p>}
    {(error || invalid) && <div className={styles.status} role="status"><span>{error || 'Showing the static diagram. Overview configuration needs updating.'}</span>
      {!ready && error && <button type="button" title="Retry diagram" aria-label="Retry diagram" onClick={() => setRetry(value => value + 1)}><RefreshCw size={18} /></button>}
    </div>}
    {(decorations.length > 0 || workflow?.summary) && <div className={styles.detail} aria-live="polite" aria-atomic="true">
      <div className={styles.detailTitle}>{component ? <DiagramIcon kind={component.kind} size={20} /> : <Network size={20} />}
        <h4>{component?.label || 'System overview'}</h4>
        {component && <button type="button" title="Clear selection" aria-label="Clear selection" onClick={() => setSelected(null)}><X size={17} /></button>}
      </div>
      {(component?.description || workflow.summary) && <p>{component?.description || workflow.summary}</p>}
      {component && (incoming.length > 0 || outgoing.length > 0) && <div className={styles.connections}>
        {incoming.length > 0 && <div><span>From</span>{incoming.map(edge => neighbor(edge, edge.from))}</div>}
        {outgoing.length > 0 && <div><span>To</span>{outgoing.map(edge => neighbor(edge, edge.to))}</div>}
      </div>}
    </div>}
  </section>;
}
