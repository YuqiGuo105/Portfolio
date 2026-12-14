import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera, Vector3, Ray, Sphere } from "three";
import { bindGlobeMotion, fitAltitude, zoomAround, wheelFactor } from "../src/lib/globeMotion.mjs";
import { pinPoints } from "../src/lib/globePinLayer.mjs";
import { loadWorld, projectMarkers, MARKER_LIMIT, minimumViewAltitude, cellPixels } from "../src/lib/globePins.mjs";
import { visitorAreas } from "../src/lib/server/visitorAreas.mjs";

test("the world fits both short screens and narrow cards", () => {
  for (const [w, h] of [[280, 420], [366, 561], [1100, 480], [812, 375]]) {
    const altitude = fitAltitude(w, h, 50);
    const diameter = h / Math.tan(25 * Math.PI / 180) / Math.sqrt((1 + altitude) ** 2 - 1);
    assert.ok(diameter <= Math.min(w,h) * 0.92 + 1e-6);
    if (w >= h) assert.equal(altitude, 2.2);
    else assert.ok(diameter >= w * 0.90);
  }
});

test("pointer stays over the same location, even across the date line", () => {
  function hit(pov, x, y) {
    const camera = new PerspectiveCamera();
    camera.position.setFromSphericalCoords(1+pov.altitude, (90-pov.lat)*Math.PI/180, pov.lng*Math.PI/180);
    camera.lookAt(0, 0, 0);
    const direction = new Vector3(x,y,-1).normalize().applyQuaternion(camera.quaternion);
    return new Ray(camera.position, direction).intersectSphere(new Sphere(new Vector3(), 1), new Vector3());
  }
  const pov = {lat: 30, lng: 179, altitude: 2};
  for (const [x,y] of [[0,0], [0.21,0.12], [-0.1,-0.2]]) {
    const next = zoomAround(pov, 0.4, x, y);
    assert.ok(hit(pov,x,y).distanceTo(hit(next,x,y)) < 1e-6);
    const back = zoomAround(next, 2, x, y);
    assert.ok(Math.abs(back.lat - 30) < 1e-6 && Math.abs(back.lng - 179) < 1e-6);
  }
  assert.deepEqual(zoomAround(pov, 1, 1, 1), {...pov, altitude:1});
});

test("wheel deltas are normalized, bounded and reversible", () => {
  assert.equal(wheelFactor(3, 1, false, 500), wheelFactor(48, 0, false, 500));
  assert.ok(wheelFactor(-5000, 0, true, 600) > 0.65);
  assert.ok(Math.abs(wheelFactor(-30,0,false,400)*wheelFactor(30,0,false,400)-1) < 1e-9);
});

test("idle rotation follows the last interaction, visibility and motion preference", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controls = Object.assign(new EventTarget(), { touches: {} });
  const document = Object.assign(new EventTarget(), { hidden: false });
  const reduced = Object.assign(new EventTarget(), { matches: false });
  const canvas = new EventTarget();
  const noop = () => {};
  let pov, nextFrame;
  const globe = {
    controls: () => controls, camera: () => ({ fov: 50 }),
    renderer: () => ({ domElement: canvas }),
    pointOfView: value => value ? (pov = value) : pov,
    pauseAnimation: noop, resumeAnimation: noop,
  };
  const globals = { document, window: { matchMedia: () => reduced },
    requestAnimationFrame: fn => { nextFrame = fn; }, cancelAnimationFrame: noop };
  Object.assign(globalThis, globals);
  t.after(() => { for (const name of Object.keys(globals)) delete globalThis[name]; });
  const motion = bindGlobeMotion(globe, { onMove: noop, onSettle: noop, onInteract: noop });
  const tick = ms => t.mock.timers.tick(ms);
  motion.ready();
  tick(900);
  assert.equal(controls.autoRotate, true);
  const speed = controls.autoRotateSpeed;
  controls.dispatchEvent(new Event("start"));
  controls.dispatchEvent(new Event("end"));
  tick(1900);
  controls.dispatchEvent(new Event("start"));
  tick(2500);
  assert.equal(controls.autoRotate, false, "holding a drag cancels the previous timer");
  controls.dispatchEvent(new Event("end"));
  tick(1999);
  assert.equal(controls.autoRotate, false);
  tick(1);
  assert.equal(controls.autoRotate, true);

  motion.fly({ lat: 30, lng: 40, altitude: 0.22 }, 0);
  nextFrame(performance.now());
  assert.equal(controls.autoRotate, false);
  tick(2000);
  assert.equal(controls.autoRotate, true);
  assert.ok(controls.autoRotateSpeed > 0 && controls.autoRotateSpeed < speed);
  assert.equal(pov.lng, 40);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(controls.autoRotate, false);
  reduced.matches = true;
  reduced.dispatchEvent(new Event("change"));
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(controls.autoRotate, false);
  reduced.matches = false;
  reduced.dispatchEvent(new Event("change"));
  assert.equal(controls.autoRotate, true);
  motion.reset();
  nextFrame(performance.now() + 500);
  motion.dispose();
  tick(3000);
  assert.equal(controls.autoRotate, false);
});

test("metro projection retains real weights and checks truncation before filtering", () => {
  const rows = [{lat:0, lng:0, visitorSessions:42, pageViews:100},
    {lat:60, lng:20, pageViews:7}, {lat:null,lng:1}, {lat:100,lng:2}];
  assert.equal(projectMarkers(rows).pins.length,0,"never use a legacy response with fine coordinates");
  const { pins, complete } = projectMarkers({items:visitorAreas(rows)});
  assert.deepEqual(pins.map(p => p.count), [42,7]);
  assert.equal(complete,true);
  assert.equal(projectMarkers(Array(MARKER_LIMIT).fill(null)).complete,false);
  assert.throws(() => projectMarkers({}), /Invalid/);
});

test("reordered and refreshed markers retain their anchor and fade state", () => {
  const pins = [{lat:3, lng:30, count:3},{lat:-1, lng:30, count:3},{lat:0, lng:0, count:7}];
  const a = pinPoints(pins);
  a[0].alpha = 0.6;
  const b = pinPoints([...pins].reverse(), a);
  assert.deepEqual(b.map(p => p.key), a.map(p => p.key));
  assert.equal(b[0].key,"0|0");
  assert.equal(b[0].alpha,0.6);
  assert.equal(b[0].position.z,1);
  assert.equal(pinPoints(pins.slice(0,1),b).length,1);
});

test("concurrent reads share only the same window; failures retry and stale entries refresh", async t => {
  let calls = 0;
  let now = 1000;
  t.mock.method(Date,"now", () => now);
  t.mock.method(globalThis, "fetch", async url => {
    calls++;
    if (calls === 1) assert.equal(url,"/local-test/visits/markers?window=all&projection=metro50");
    return {ok:calls !== 3, status:503, json:async () => Array(calls === 2 ? 6000 : 1600).fill(null)};
  });
  const read = range => loadWorld("/local-test",range);
  const first = read("all");
  assert.equal(first,read("all"));
  assert.equal((await first).complete,true);
  await read("all");
  assert.equal(calls,1);
  assert.equal((await read("7d")).complete,false);
  assert.equal(calls,2);
  now += 61000;
  await assert.rejects(read("all"),/503/);
  await read("all");
  assert.equal(calls,4);
});

test("Salt Lake City and nearby suburbs stay together even across a cell boundary", () => {
  const rows = [
    {lat:40.76,lng:-111.89,city:"SLC",name:"Salt Lake City",country:"US",region:"UT",geoAreaId:"internal",pageViews:8,visitorSessions:4},
    {lat:41.22,lng:-111.97,name:"Ogden",country:"US",region:"UT",pageViews:2,visitorSessions:1},
    {lat:40.3,lng:-111.7,name:"Orem",country:"US",region:"UT",pageViews:3,visitorSessions:1},
    {lat:40.76,lng:-111.89,geoLevel:"COUNTRY",count:999}
  ];
  const areas = visitorAreas(rows);
  assert.deepEqual(areas,visitorAreas(rows.reverse()));
  assert.equal(areas.length,1);
  const [area] = areas;
  assert.notEqual(area.lat,40.76);
  assert.deepEqual(area,{lat:area.lat,lng:area.lng,pageViews:13,count:13,visitorSessions:6,areaMiles:50});
  const points = pinPoints(projectMarkers(areas).pins);
  assert.equal(points.length, 1);
  assert.equal(points[0].aggregated, true);
  assert.equal(points[0].count, 6);
  const legacy = pinPoints([{lat:area.lat, lng:area.lng, count:1}], points);
  assert.equal(legacy[0].aggregated, false, "a reused point cannot inherit area status");
});

test("same city, antimeridian and near-pole points do not split; isolated areas stay distinct", () => {
  const city = {name:"Test city",country:"US",region:"UT",geoLevel:"METRO",count:1};
  assert.equal(visitorAreas([{...city,lat:41,lng:-110},{...city,lat:40,lng:-111}]).length,1);
  assert.equal(visitorAreas([{lat:0,lng:179.9},{lat:0,lng:-179.9}]).length,1);
  assert.equal(visitorAreas([{lat:89.9,lng:0},{lat:89.9,lng:178}]).length,1);
  assert.equal(visitorAreas([{lat:20,lng:10},{lat:22,lng:10}]).length,2);
});

test("short edge fits at least two 50-mile areas even after expansion and rotation", () => {
  for (const [w,h] of [[314,418],[390,850],[1200,410],[740,330]]) {
    const closest = minimumViewAltitude(w,h,50);
    assert.ok(Math.abs(cellPixels(closest,50,h)*2 - Math.min(w,h)) < 1e-6);
  }
});
