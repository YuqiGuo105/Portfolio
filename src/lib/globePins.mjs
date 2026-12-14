// The public map has one geographic floor, independent of camera zoom.
const EARTH_RADIUS_KM = 6371;
export const AREA_MILES = 50;
export const APPROX_CELL_KM = AREA_MILES * 1.609344;
// The regional halo reaches full opacity at this diameter in CSS pixels.
export const APPROX_MIN_PX = 40;

// On-screen size (CSS px) of an approximate cell at the centre of the view, for a camera `altitude` globe
// radii up with a vertical field of view of `fovDeg`, drawing `cssHeight` pixels tall.
export function cellPixels(altitude, fovDeg, cssHeight) {
  const a = Math.max(0, Number(altitude) || 0);
  const groundKm = 2 * a * EARTH_RADIUS_KM * Math.tan(((Number(fovDeg) || 50) * Math.PI) / 360);
  const height = Number(cssHeight) || 0;
  return groundKm > 0 && height > 0 ? (APPROX_CELL_KM * height) / groundKm : 0;
}

export const showsApproximateAreas = (altitude, fovDeg, cssHeight) => cellPixels(altitude, fovDeg, cssHeight) >= APPROX_MIN_PX;

// Keep at least two public areas across the short edge, even in portrait.
export function minimumViewAltitude(width, height, fov) {
  const shortEdge = Math.max(1, Math.min(width, height));
  return cellPixels(1, fov, height) * 2 / shortEdge;
}

// Explicit limit for a focused query. The homepage uses the aggregator's
// default LIMIT_CITY and the proxy's backed-up visits/markers?window=all key.
export const MARKER_LIMIT = 1600;
const WORLD_MARKER_LIMIT = 6000;
// While the world list is complete, panning and zooming re-use it; it is refreshed quietly at most
// this often, when the visitor interacts.
export const WORLD_REFRESH_MS = 60000;

// The dashboard, analytics page and WebGL layer can mount at different times.
// Share only the public metro projection, never a viewport or a user's location.
const worlds = new Map();
export function loadWorld(api, range) {
  const key = api + "|" + range;
  const entry = worlds.get(key);
  if (entry && (!entry.loaded || Date.now() - entry.loaded < WORLD_REFRESH_MS)) return entry.promise;
  const next = {};
  const params = new URLSearchParams({ window: range, projection: "metro50" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  next.promise = fetch(api + "/visits/markers?" + params, { signal: controller.signal })
    .then(async res => {
      if (!res.ok) throw new Error("markers " + res.status);
      const { pins, complete } = projectMarkers(await res.json(), WORLD_MARKER_LIMIT);
      next.loaded = Date.now();
      return { pins, complete, loaded: next.loaded };
    })
    .catch(error => { worlds.delete(key); throw error; })
    .finally(() => clearTimeout(timer));
  worlds.set(key, next);
  return next.promise;
}

export function projectMarkers(body, limit = MARKER_LIMIT) {
  const rows = Array.isArray(body) ? body : body?.items;
  if (!Array.isArray(rows)) throw new Error("Invalid globe marker response");
  const pins = [];
  for (const row of rows) {
    if (row?.areaMiles !== AREA_MILES || row.lat == null || row.lng == null) continue;
    const lat = Number(row.lat), lng = Number(row.lng);
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) continue;
    const views = Number(row.pageViews ?? row.count) || 0;
    const sessions = Number(row.visitorSessions ?? row.estimatedVisitors) || 0;
    pins.push({ lat, lng, count: sessions || views || 1, areaMiles: AREA_MILES });
  }
  return { pins, complete: rows.length < limit };
}

// What a camera move needs from the markers API: nothing ("none"), the whole world list ("world"),
// or the visible box ("bbox", only while the world list was truncated).
export function pinRequestFor({ haveWorld, worldComplete, worldAgeMs, force = false, zoomBucket }) {
  if (!haveWorld) return "world";
  if (worldComplete) return force || worldAgeMs >= WORLD_REFRESH_MS ? "world" : "none";
  return zoomBucket === "world" ? "world" : "bbox";
}
