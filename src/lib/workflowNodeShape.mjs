// Preserve Mermaid's measured bounds and edge anchors when decorating a queue/stream.
export function horizontalCylinderPath({ x, y, width, height }) {
  const cap = Math.min(10, width / 8), half = height / 2;
  const left = x + cap, right = x + width - cap, bottom = y + height;
  return `M ${left} ${y} H ${right} A ${cap} ${half} 0 0 1 ${right} ${bottom} H ${left} A ${cap} ${half} 0 0 1 ${left} ${y} Z M ${left} ${y} A ${cap} ${half} 0 0 1 ${left} ${bottom}`;
}

export function decorateWorkflowShape(node, component) {
  const horizontal = component.shape === 'horizontal-cylinder'
    || (!component.shape && ['stream', 'queue'].includes(component.kind));
  if (!horizontal) return;
  const original = node.querySelector(':scope > rect, :scope > path, :scope > polygon');
  if (!original?.getBBox) return;
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  shape.setAttribute('d', horizontalCylinderPath(original.getBBox()));
  shape.setAttribute('class', original.getAttribute('class') || 'label-container');
  shape.setAttribute('data-shape', 'horizontal-cylinder');
  original.replaceWith(shape);
}
