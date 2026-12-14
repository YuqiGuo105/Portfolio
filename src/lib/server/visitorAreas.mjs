import { cellToLatLng, gridDisk, greatCircleDistance, latLngToCell } from "h3-js";
import { APPROX_CELL_KM, AREA_MILES } from "../globePins.mjs";

// Fixed regional anchors, never an individual's coordinate or a moving
// weighted centroid. Resolution 3 is deliberately coarser than city blocks.
const RESOLUTION = 3;
const nonnegative = n => Number.isFinite(+n) && +n > 0 ? +n : 0;
const normalized = value => String(value || "").trim().toLowerCase();
const center = cell => {
  const [lat, lng] = cellToLatLng(cell);
  return { lat: +lat.toFixed(2), lng: +lng.toFixed(2) };
};

export function visitorArea(lat, lng) {
  return center(latLngToCell(lat, lng, RESOLUTION));
}

// Group the whole window before applying a viewport. Otherwise slightly
// different bounding boxes can separate individual locations inside a city.
export function visitorAreas(body) {
  const rows = Array.isArray(body) ? body : body?.items;
  if (!Array.isArray(rows)) throw new Error("Invalid marker response");
  const candidates = [];
  for (const row of rows) {
    if (!row || (row.geoLevel && !["metro", "city"].includes(normalized(row.geoLevel)))) continue;
    const lat = row.lat, lng = row.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const name = normalized(row.name), country = normalized(row.country);
    const city = country && name && name !== country && name !== "unknown"
      ? JSON.stringify([country, normalized(row.region), name]) : null;
    const pageViews = nonnegative(row.pageViews ?? row.count);
    const sessions = nonnegative(row.visitorSessions ?? row.estimatedVisitors);
    candidates.push({ lat, lng, city, pageViews, sessions });
  }
  candidates.sort((a,b) => b.sessions - a.sessions || b.pageViews - a.pageViews || a.lat - b.lat || a.lng - b.lng);
  const cities = new Map(), areas = new Map();
  for (const row of candidates) {
    const cell = latLngToCell(row.lat, row.lng, RESOLUTION);
    let area = (row.city && cities.get(row.city)) || areas.get(cell);
    if (!area) {
      // A metro may straddle a cell edge (including the date line).
      const point = [row.lat, row.lng];
      for (const neighbour of gridDisk(cell, 2)) {
        const other = areas.get(neighbour);
        if (other && greatCircleDistance(point, other.anchor, "km") <= APPROX_CELL_KM) {
          area = other;
          break;
        }
      }
      if (!area) {
        area = { anchor: point, ...center(cell), visitorSessions: 0, pageViews: 0 };
        areas.set(cell, area);
      }
    }
    if (row.city) cities.set(row.city, area);
    area.visitorSessions += row.sessions;
    area.pageViews += row.pageViews;
  }
  // Whitelist the public projection. Raw anchors, geoAreaId, names and
  // per-location counts must never pass through the website or its backup.
  return [...areas.values()].map(({ lat, lng, visitorSessions, pageViews }) =>
    ({ lat, lng, visitorSessions, pageViews, count: pageViews, areaMiles: AREA_MILES }));
}
