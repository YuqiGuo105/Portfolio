import DOMPurify from 'dompurify';

export function sanitizeDiagram(source) {
  const fragment = DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['foreignObject'],
    RETURN_DOM_FRAGMENT: true,
  });
  // Mermaid positions linked nodes on the anchor, not on the node itself.
  // Replace links after sanitizing so removing navigation never loses geometry.
  for (const anchor of fragment.querySelectorAll('a')) {
    const group = anchor.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
    for (const name of ['transform', 'id', 'class']) {
      if (anchor.hasAttribute(name)) group.setAttribute(name, anchor.getAttribute(name));
    }
    const href = anchor.getAttribute('href') || anchor.getAttribute('xlink:href');
    if (/^#[A-Za-z][\w:-]*$/.test(href || '')) {
      group.setAttribute('data-diagram-link', href.slice(1));
      group.setAttribute('role', 'link');
      group.setAttribute('tabindex', '0');
      group.setAttribute('aria-label', anchor.textContent.trim());
    }
    group.append(...anchor.childNodes);
    anchor.replaceWith(group);
  }
  return fragment;
}
