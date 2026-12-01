// Convert all selected SVG bounds into the root coordinate system, not just the first node.
export function workflowBounds(svg, elements) {
  const root = svg.getCTM?.();
  if (!root) return null;
  const points = elements.flatMap(element => {
    const transform = element.getCTM?.();
    if (!transform) return [];
    const matrix = root.inverse().multiply(transform), box = element.getBBox();
    return [[box.x, box.y], [box.x + box.width, box.y + box.height], [box.x, box.y + box.height], [box.x + box.width, box.y]]
      .map(([x, y]) => ({ x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f }));
  });
  if (!points.length) return null;
  const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
  return { x, y, width: Math.max(...points.map(p => p.x)) - x, height: Math.max(...points.map(p => p.y)) - y };
}

export function frameWorkflow(bounds, viewport, zoom = 1) {
  const width = Math.max(bounds.width + 96, viewport.width / 1.15) / zoom;
  const height = Math.max(bounds.height + 80, viewport.height / 1.15) / zoom;
  return [bounds.x + bounds.width / 2 - width / 2, bounds.y + bounds.height / 2 - height / 2, width, height].join(' ');
}

export function zoomWorkflow(viewBox, from, to) {
  const [x, y, width, height] = viewBox.split(/\s+/).map(Number);
  const nextWidth = width * from / to, nextHeight = height * from / to;
  return [x + (width - nextWidth) / 2, y + (height - nextHeight) / 2, nextWidth, nextHeight].join(' ');
}

// Keep the whole overview on one screen; zoom changes the viewBox, not the canvas height.
export function workflowStageHeight(width, viewportHeight) {
  return Math.max(240, Math.min(width < 480 ? 420 : 560, viewportHeight - 240));
}
