import { Matrix4, Vector3 } from "three";
import { APPROX_MIN_PX, AREA_MILES, cellPixels } from "./globePins.mjs";

const smooth = value => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

// Stable priority: a city's anchor never moves to a weighted midpoint at sea.
export function pinPoints(pins, previous = []) {
  const points = new Map(previous.map(p => [p.key, p]));
  const next = new Map();
  for (const pin of pins) {
    const key = pin.lat + "|" + pin.lng;
    if (next.has(key)) continue;
    const phi = pin.lat * Math.PI / 180;
    const theta = pin.lng * Math.PI / 180;
    const p = points.get(key) || {
      key, position: new Vector3(Math.cos(phi) * Math.sin(theta), Math.sin(phi), Math.cos(phi) * Math.cos(theta)),
      alpha: 0, selected: false,
    };
    p.count = pin.count;
    p.aggregated = pin.areaMiles === AREA_MILES;
    next.set(key, p);
  }
  return [...next.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

// One reusable sprite instead of rebuilding a CSS2D tree for every density change.
function pinSprite() {
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.shadowColor = "rgba(10,22,36,0.45)";
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = "#f97316";
  ctx.fillRect(10.75, 12, 2.5, 18);
  ctx.beginPath();
  ctx.arc(12, 10, 6.5, 0, 2 * Math.PI);
  ctx.fill();
  ctx.shadowBlur = ctx.shadowOffsetY = 0;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.stroke();
  return canvas;
}

export function createPinLayer(canvas, radius) {
  const ctx = canvas.getContext("2d");
  const sprite = pinSprite();
  const matrix = new Matrix4(), last = new Matrix4(), screen = new Vector3();
  let points = [], scope, dirty = true, lastTime = 0;
  let width = 0, height = 0, cols = 0, grid;
  const cell = 24;

  return {
    resize(w, h) {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = w;
      height = h;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      cols = Math.ceil(w / cell) + 6;
      grid = new Int32Array(cols * (Math.ceil(h / cell) + 6));
      dirty = true;
    },
    setPins(pins, windowKey) {
      const previous = scope === windowKey ? points : [];
      scope = windowKey;
      points = pinPoints(pins, previous);
      // Let cached pins retire gently, but never show a different range's data.
      const retained = new Set(points);
      for (const point of previous) {
        if (point.alpha && !retained.has(point)) {
          point.retiring = true;
          points.push(point);
        }
      }
      for (const point of retained) point.retiring = false;
      dirty = true;
    },
    draw(camera, reduced) {
      if (!width || !height) return;
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      if (!dirty && matrix.equals(last)) return;
      last.copy(matrix);
      const now = performance.now();
      const step = reduced ? 1 : Math.min(50, now - lastTime) / 165;
      lastTime = now;
      dirty = false;
      const alt = camera.position.length() / radius - 1;
      const area = Math.min(4000, cellPixels(alt, camera.fov, height));
      const coverage = smooth((area - APPROX_MIN_PX * 0.55) / (APPROX_MIN_PX * 0.45));
      const margin = Math.max(32, area / 2);
      const scale = 0.77 + 0.23 * smooth((2.3 - alt) / 2);
      ctx.clearRect(0, 0, width, height);
      grid.fill(-1);
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const horizon = camera.position.dot(p.position) / radius - 1;
        if (horizon <= 0) { p.alpha = 0; p.selected = false; continue; }
        screen.copy(p.position).multiplyScalar(radius).applyMatrix4(matrix);
        const x = (1 + screen.x) * width / 2, y = (1 - screen.y) * height / 2;
        const outside = Math.max(-x, x - width, -y, y - height);
        if (outside > margin) {
          p.alpha = 0; p.selected = false; continue;
        }
        if (coverage > 0) {
          if (p.retiring) { p.alpha = 0; continue; }
          const gradient = ctx.createRadialGradient(x,y,0,x,y,area / 2);
          gradient.addColorStop(0.5, p.aggregated ? "rgba(249,115,22,.20)" : "rgba(249,115,22,.34)");
          gradient.addColorStop(1, "rgba(249,115,22,0)");
          ctx.globalAlpha = coverage;
          ctx.fillStyle = gradient;
          ctx.fillRect(x-area/2,y-area/2,area,area);
          // A halo can overlap the viewport even when its pin lies outside the grid.
          if (outside > 32 || (!p.aggregated && coverage >= 1)) {
            p.alpha = 0; p.selected = false; continue;
          }
        }
        // A small hysteresis band prevents flicker near a collision threshold.
        const distance = (p.selected ? 19 : 23) * scale;
        const slot = (Math.floor(y / cell) + 3) * cols + Math.floor(x / cell) + 3;
        let visible = !p.retiring;
        for (let row = -1; visible && row <= 1; row++) {
          for (let j = slot + row * cols - 1; visible && j <= slot + row * cols + 1; j++) {
            for (let k = grid[j]; k >= 0; k = points[k].next) {
              const other = points[k];
              if ((other.x-x)**2 + (other.y-y)**2 < distance**2) { visible = false; break; }
            }
          }
        }
        p.selected = visible;
        if (visible) {
          p.x = x; p.y = y; p.next = grid[slot]; grid[slot] = i;
        }
        const target = visible ? 1 : 0;
        p.alpha += Math.sign(target-p.alpha) * Math.min(step, Math.abs(target-p.alpha));
        if (p.alpha !== target) dirty = true;
        if (!p.alpha) continue;
        // Only a public region centre keeps a solid marker at close range.
        ctx.globalAlpha = (p.aggregated ? 1 : 1 - coverage) * p.alpha * smooth(horizon / (alt * 0.24));
        ctx.drawImage(sprite, x - 12 * scale, y - 30 * scale, 24 * scale, 32 * scale);
      }
      while (points.at(-1)?.retiring && !points.at(-1).alpha) points.pop();
    },
  };
}
