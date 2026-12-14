import { DEFAULT_MIN_ALTITUDE } from "./globeTiles.mjs";
import { minimumViewAltitude } from "./globePins.mjs";

const RAD = Math.PI / 180;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const sphereRadius = 100;
const IDLE_ROTATION_MS = 2000;

// Match the deployed homepage camera. Only pull back on narrow screens where
// a perspective sphere would reach the edges (radius = tan(asin(1 / distance))).
export function fitAltitude(width, height, fov) {
  const radius = 0.92 * Math.min(1, width / height) * Math.tan(fov * RAD / 2);
  return Math.max(2.2, Math.hypot(1, 1 / radius) - 1);
}

export function wheelFactor(delta, mode, ctrl, height) {
  const pixels = delta * (mode === 1 ? 16 : mode === 2 ? height : 1);
  return Math.exp(clamp(pixels * (ctrl ? 0.009 : 0.00056), -0.38, 0.38));
}

// Invert the north-up camera projection at the new altitude. This keeps the
// location under the pointer fixed without panning the orbit target off Earth.
export function zoomAround(pov, altitude, x, y) {
  const result = { lat: pov.lat, lng: pov.lng, altitude };
  const r = Math.hypot(x, y);
  if (r < 1e-6) return result;
  const beta = Math.atan(r);
  const angle = alt => Math.asin(Math.min(1, (1 + alt) * Math.sin(beta))) - beta;
  if ((1 + pov.altitude) * Math.sin(beta) >= 1) return result;
  const east = x / r, north = y / r;
  const from = angle(pov.altitude), to = angle(altitude);
  const latitude = pov.lat * RAD;
  const longitudeOffset = (a, lat) => Math.atan2(east * Math.sin(a),
    Math.cos(a) * Math.cos(lat) - north * Math.sin(a) * Math.sin(lat));
  const sinLat = Math.cos(from) * Math.sin(latitude) + north * Math.sin(from) * Math.cos(latitude);
  const u = Math.cos(to), v = north * Math.sin(to);
  const next = Math.asin(clamp(sinLat / Math.hypot(u, v), -1, 1)) - Math.atan2(v, u);
  if (Math.abs(next) >= Math.PI / 2 || Math.abs(latitude - next) > Math.PI / 4) return result;
  const offset = longitudeOffset(from, latitude) - longitudeOffset(to, next);
  if (Math.abs(offset) > Math.PI / 2) return result;
  return { lat: next / RAD, lng: pov.lng + offset / RAD, altitude };
}

export function bindGlobeMotion(globe, { onMove, onInteract, onSettle }) {
  const controls = globe.controls(), camera = globe.camera(), canvas = globe.renderer().domElement;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const home = { lat: 15, lng: 0, altitude: 2.2 };
  let frame, resumeTimer, settleTimer, pinch, target, anchor, activeFlight;
  let inView = true, paused = false, atHome = true, idle = false, lastTime;
  let imageryFloor = DEFAULT_MIN_ALTITUDE, areaFloor = 0;
  const updateFloor = () => {
    controls.minDistance = sphereRadius * (1 + Math.max(imageryFloor, areaFloor));
  };
  const limit = a => clamp(a, controls.minDistance / sphereRadius - 1, home.altitude * 1.35);
  const current = () => globe.pointOfView();
  const syncRotation = () => {
    controls.autoRotate = idle && !paused && !reduced.matches;
    // Keep close-ups drifting at about the same screen speed as the world view.
    if (controls.autoRotate) controls.autoRotateSpeed = 0.55 * Math.min(1, current().altitude / 2.2);
  };
  const scheduleRotation = (delay = IDLE_ROTATION_MS) => {
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      idle = true;
      syncRotation();
    }, delay);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(resumeTimer);
    clearTimeout(settleTimer);
    activeFlight = null;
    idle = false;
    controls.autoRotate = false;
    target = null;
  };
  const start = () => {
    stop();
    atHome = false;
    onInteract();
  };
  const settle = () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(onSettle, 150);
    scheduleRotation();
  };
  const resize = (w, h) => {
    if (w < 2 || h < 2) return;
    const before = home.altitude;
    areaFloor = minimumViewAltitude(w, h, camera.fov);
    updateFloor();
    home.altitude = fitAltitude(w, h, camera.fov);
    controls.maxDistance = sphereRadius * (1 + home.altitude * 1.35);
    const pov = current();
    // Preserve the framing of a rotated world view through portrait/landscape changes.
    if (atHome || Math.abs(pov.altitude - before) < 0.001) globe.pointOfView({ ...pov, altitude: home.altitude });
    else if (pov.altitude < areaFloor) globe.pointOfView({ ...pov, altitude: areaFloor });
    syncRotation();
  };
  const zoomFrame = time => {
    const pov = current();
    const amount = reduced.matches ? 1 : 1 - Math.exp(-clamp(time - lastTime, 1, 64) / (pinch ? 32 : 68));
    lastTime = time;
    target = limit(target);
    const remaining = Math.log(target / pov.altitude) * (1 - amount);
    const done = Math.abs(remaining) < 0.002;
    globe.pointOfView(zoomAround(pov, done ? target : target * Math.exp(-remaining), anchor.x, anchor.y));
    if (!done) frame = requestAnimationFrame(zoomFrame);
    else {
      target = null;
      if (!pinch) settle();
    }
  };
  const zoom = (factor, x, y) => {
    if (target == null) {
      start();
      lastTime = performance.now();
      frame = requestAnimationFrame(zoomFrame);
    }
    target = limit((target ?? current().altitude) * factor);
    anchor = { x: x || 0, y: y || 0 };
  };
  const zoomAt = (factor, clientX, clientY) => {
    const box = canvas.getBoundingClientRect();
    const scale = 2 * Math.tan(camera.fov * RAD / 2) / box.height;
    zoom(factor, (clientX - box.left - box.width/2) * scale, (box.top + box.height/2 - clientY) * scale);
  };
  const wheel = event => {
    event.preventDefault();
    zoomAt(wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey, canvas.clientHeight), event.clientX, event.clientY);
  };
  const distance = (a,b) => Math.hypot(a.clientX-b.clientX, a.clientY-b.clientY);
  const touch = event => {
    if (event.touches.length !== 2) {
      if (pinch) {
        pinch = null;
        if (!event.touches.length) settle();
      }
      return;
    }
    event.preventDefault();
    const [a,b] = event.touches;
    const dist = distance(a,b);
    if (!pinch) start();
    else if (dist) zoomAt(pinch / dist, (a.clientX+b.clientX)/2, (a.clientY+b.clientY)/2);
    pinch = dist;
  };
  const prevent = event => event.preventDefault();
  const fly = (destination, duration) => {
    start();
    const from = current(), begin = performance.now();
    const delta = ((destination.lng - from.lng + 540) % 360) - 180;
    const move = now => {
      const t = reduced.matches || !duration ? 1 : clamp((now - begin) / duration, 0, 1);
      const k = t*t*(3-2*t);
      globe.pointOfView({
        lat: from.lat + (destination.lat - from.lat) * k,
        lng: from.lng + delta * k,
        altitude: limit(from.altitude * Math.pow(destination.altitude / from.altitude, k)),
      });
      if (t < 1) frame = requestAnimationFrame(move);
      else {
        activeFlight = null;
        onSettle();
        scheduleRotation();
      }
    };
    activeFlight = move;
    frame = requestAnimationFrame(move);
  };
  const change = () => {
    if (!paused) onMove(controls.autoRotate);
  };
  const visibility = () => {
    const next = !inView || document.hidden;
    if (next === paused) return;
    paused = next;
    syncRotation();
    if (paused) globe.pauseAnimation();
    else { globe.resumeAnimation(); onSettle(); }
  };
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    visibility();
  }, { rootMargin: "48px" });
  observer?.observe(canvas);
  document.addEventListener("visibilitychange", visibility);
  visibility();
  controls.enableZoom = false;
  controls.zoomToCursor = false;
  controls.enablePan = false;
  controls.touches.TWO = null;
  controls.dampingFactor = 0.12;
  updateFloor();
  controls.autoRotate = false;
  globe.pointOfView(home);
  controls.addEventListener("start", start);
  controls.addEventListener("change", change);
  controls.addEventListener("end", settle);
  canvas.addEventListener("wheel", wheel, { passive: false });
  const touches = ["touchstart", "touchmove", "touchend", "touchcancel"];
  const gestures = ["gesturestart", "gesturechange", "gestureend"];
  touches.forEach(type => canvas.addEventListener(type, touch, { passive: false }));
  gestures.forEach(type => canvas.addEventListener(type, prevent, { passive: false }));
  reduced.addEventListener("change", syncRotation);
  return {
    resize, zoom, fly,
    setImageryFloor(value) { imageryFloor = value; updateFloor(); },
    get zooming() { return target != null || Boolean(pinch || activeFlight); },
    reset() { fly(home, 490); atHome = true; },
    ready() {
      if (atHome && !idle && !activeFlight && !resumeTimer) scheduleRotation(900);
    },
    dispose() {
      stop();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      reduced.removeEventListener("change", syncRotation);
      controls.removeEventListener("start", start);
      controls.removeEventListener("change", change);
      controls.removeEventListener("end", settle);
      canvas.removeEventListener("wheel", wheel);
      touches.forEach(type => canvas.removeEventListener(type, touch));
      gestures.forEach(type => canvas.removeEventListener(type, prevent));
    },
  };
}
