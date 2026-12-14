import assert from "node:assert/strict";
import { globeDrift } from "./helpers/globeDrift.mjs";
import { visitorAreas } from "../src/lib/server/visitorAreas.mjs";
const { webkit } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const baseline = process.argv.includes("--baseline");
const stress = process.argv.includes("--stress");
const origin = process.env.TEST_ORIGIN || (baseline ? "http://127.0.0.1:3181" : "http://127.0.0.1:3179");
const browser = await webkit.launch();

// Read a rendered pixel before WebGL clears its non-persistent back buffer.
async function rendered(canvas) {
  return canvas.evaluate(c => new Promise(resolve => {
    const gl = c.getContext('webgl2');
    const pixel = new Uint8Array(4);
    const original = gl.drawElements;
    const finish = result => {
      clearTimeout(timer);
      gl.drawElements = original;
      resolve(result);
    };
    const timer = setTimeout(() => finish(false), 1800);
    gl.drawElements = function(...args) {
      original.apply(this, args);
      if (args[1] < 2000) return;
      gl.readPixels(c.width >> 1, c.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (pixel[3] && pixel[0]+pixel[1]+pixel[2]) finish(true);
    };
  }));
}

const points = [[37.8,-122.4],[37.3,-121.9],[40.8,-74],[41.9,-87.6],[40.8,-111.9],[34.1,-118.2],[47.6,-122.3],[51.5,-0.1],[48.9,2.3],[52.5,13.4],[52.4,4.9],[50.9,4.3],[41.9,12.5],[51.5,-0.3],[53.5,-2.2],[44.8,20.4],[6.5,3.4],[30,31.2],[25.2,55.3],[-26,28],[33.6,-7.6],[38.7,-9.1],[59.9,10.8],[28.6,77.2],[35.7,139.7],[31.2,121.5],[39.9,116.4],[1.3,103.8],[-23.5,-46.6],[-33.9,151.2]];
const items = Array.from({ length: stress ? 1400 : points.length }, (_, i) => {
  const [lat, lng] = points[i % points.length];
  const radius = stress ? Math.sqrt(i) * 0.31 : 0;
  return {lat:lat + radius * Math.cos(i*2.4), lng:lng + radius * Math.sin(i*2.4),
    visitorSessions:1500-i, pageViews:2000-i, name:"City "+i};
});
const publicItems = visitorAreas([...items, {lat:15,lng:0,count:7}, {lat:15.1,lng:0.1,count:3}]);
try {
 for (const width of [1440,390]) {
  const mobile = width < 500;
  const page = await browser.newPage({ viewport:{width, height:mobile?850:960}, isMobile:mobile, hasTouch:mobile, deviceScaleFactor:2 });
  page.setDefaultTimeout(15000);
  const errors = [], textures = [], tiles = [], reads = [];
  page.on('pageerror', e=>{errors.push(e.message); console.log(e.message.slice(0,180))});
  page.on('response', r=>{
    const path = new URL(r.url()).pathname;
    if(path.includes('/textures/earth_day_')) textures.push([path,r.status()]);
    if(path.includes('/api/map-tiles/')||r.url().includes("tiles.maps.eox.at")) tiles.push(r.status());
  });
  await page.addInitScript(()=>{
    localStorage.setItem('yuqi_visitors_cache_v5',JSON.stringify({fetchedAt:1,pins:[{lat:15,lng:0}]}));
    localStorage.setItem('ober-mood','night');
    localStorage.setItem('portfolioSubscriber:v1',JSON.stringify({subscriberId:'browser-test-only',subscriberToken:'browser-test-only'}));
  });
  await page.route("**/*",async route=>{
    const u = new URL(route.request().url());
    if(process.env.GLOBE_IMAGERY==="1" && (u.origin === 'https://tiles.maps.eox.at' || (u.origin === origin && u.pathname.startsWith('/api/map-tiles/')))) return route.continue();
    if(u.origin !== origin) return route.abort();
    if(u.pathname === '/api/analytics/visits/markers') {
      reads.push(u.search);
      return route.fulfill({json:baseline ? items : publicItems});
    }
    if(u.pathname.startsWith('/api/')) return route.fulfill({json:{items:[],flags:[],peers:[],totals:{}}});
    return route.continue();
  });
  await page.goto(origin+'/?subscriptionPreview=0',{waitUntil:'domcontentloaded'});
  const frame = page.locator('.globe-frame');
  const center = () => frame.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await center();
  const canvas = frame.locator("canvas").first();
  await canvas.waitFor({state:'visible'});
  await page.waitForTimeout(1200);
  await center();
  await page.waitForTimeout(3000);
  const box = await canvas.boundingBox();
  if (stress) {
    const metrics = await frame.evaluate(async el => {
      const c=el.querySelector("canvas"), b=c.getBoundingClientRect();
      const gaps=[];
      let last, start;
      await new Promise(resolve => {
        function tick(now) {
          if (last != null) gaps.push(now-last);
          if (start == null) start=now;
          last=now;
          if(now-start>=3200) { resolve(); return; }
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        let index=0;
        const wheel = setInterval(()=>{
          c.dispatchEvent(new WheelEvent("wheel",{deltaY:index<20?-90:90, clientX:b.x+b.width/2,clientY:b.y+b.height/2,bubbles:true,cancelable:true}));
          if(++index === 40) clearInterval(wheel);
        },55);
      });
      gaps.sort((a,b)=>a-b);
      return {nodes:el.querySelectorAll("*").length, fps:Math.round(1000*gaps.length/(last-start)),
        p95:gaps[Math.floor(gaps.length*.95)],max:Math.round(gaps.at(-1)), over50:gaps.filter(v=>v>50).length};
    });
    console.log({width,metrics,reads,tiles:tiles.length,errors});
    if(!baseline) assert.ok(metrics.nodes<80);
    assert.deepEqual(errors,[]);
    await page.close();
    continue;
  }
  const screenshot = phase => frame.screenshot({scale:"css",path:"/tmp/home-globe-"+(baseline?"deployed":"local")+"-"+width+"-"+phase+".png"});
  assert.ok(await rendered(canvas),"visible WebGL globe");
  assert.ok(await globeDrift(frame.locator(".pin-layer")) > 0.5, "initial view rotates without interaction");
  await screenshot("start");
  console.log({width,box,textures,reads,tiles:tiles.length,errors});
  assert.ok(textures.some(([p,s]) => p.includes(mobile?'2k':'4k') && s===200));
  assert.ok(box.width <= width && box.width > 200);
  assert.ok(box.height < 425 && box.height > 390);
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  for(let i=0;i<6;i++) {
    await canvas.evaluate(c=>{
      const b=c.getBoundingClientRect();
      c.dispatchEvent(new WheelEvent("wheel",{deltaY:-110,clientX:b.x+b.width/2,clientY:b.y+b.height/2,bubbles:true,cancelable:true}));
    });
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(process.env.GLOBE_IMAGERY==="1"?3200:600);
  await screenshot("zoom");
  console.log({width,tiles:tiles.length,ok:tiles.filter(s=>s===200).length,reads:reads.length});
  if(!baseline){
    assert.deepEqual(reads,["?window=all&projection=metro50"]);
    assert.equal(await page.evaluate(()=>localStorage.getItem("yuqi_visitors_cache_v5")),null);
    const pinCount = () => frame.locator('.pin-layer').evaluate(c=> {
      const d=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
      let n=0;
      for (let i=3;i<d.length;i+=4) if(d[i]>100) n++;
      return n;
    });
    const before = await pinCount();
    await frame.getByRole('button',{name:'Reset globe view'}).click();
    await page.waitForTimeout(800);
    const after = await pinCount();
    assert.ok(after>0 && before!==after);
    if (mobile) {
      const pinch = async (type,distance) => canvas.evaluate((el,{type,distance}) => {
        const {x,y,width,height} = el.getBoundingClientRect();
        const event = new Event(type,{bubbles:true,cancelable:true});
        const touches = distance ? [-1,1].map(sign=>({clientX:x+width/2+sign*distance,clientY:y+height/2})) : [];
        Object.defineProperty(event,'touches',{value:touches});
        el.dispatchEvent(event);
      }, {type,distance});
      await pinch('touchstart',50);
      await pinch('touchmove',80);
      await pinch('touchend',0);
    } else {
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
      await page.mouse.wheel(0,-620);
    }
    await page.waitForTimeout(650);
    assert.notEqual(await pinCount(),after);
    assert.ok(Math.abs((await canvas.boundingBox()).y - box.y)<2,"zoom must not scroll the page");
    const pins = frame.locator(".pin-layer");
    await page.waitForTimeout(500);
    assert.ok(await globeDrift(pins, 350) < 0.3, "rotation pauses during interaction");
    await page.waitForTimeout(1200);
    assert.ok(await globeDrift(pins) > 0.5, "idle rotation resumes after zoom");
    await frame.getByRole('button',{name:'Reset globe view'}).click();
    await page.waitForTimeout(750);
    await frame.getByRole('button',{name:"Expand globe"}).click();
    await page.waitForTimeout(500);
    const large = await canvas.boundingBox();
    console.log({large});
    assert.ok(large.width>=width-2 && large.height>700);
    assert.ok(await rendered(canvas),"expanded globe stays visible");
    await page.screenshot({scale:"css",path:"/tmp/home-globe-local-"+width+"-expanded.png"});
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    assert.deepEqual(await canvas.boundingBox().then(b=>[b.width,b.height]),[box.width,box.height]);
    if (process.env.GLOBE_IMAGERY==="1") {
      const zoom = frame.getByRole("button",{name:"Zoom in"});
      for (let i=0;i<2;i++) {
        await zoom.evaluate(b=>{for(let n=0;n<14;n++) b.click();});
        await page.waitForTimeout(2400);
      }
      await screenshot("privacy");
      const closeUp = await frame.locator(".pin-layer").evaluate(c => {
        const data = c.getContext("2d").getImageData(0,0,c.width,c.height).data;
        let left=c.width, right=-1, top=c.height, bottom=-1, halo=0;
        for (let i=3; i<data.length; i+=4) {
          if (data[i]>18 && data[i]<85) halo++;
          if (data[i]<200) continue;
          const pixel=(i-3)/4, x=pixel%c.width, y=Math.floor(pixel/c.width);
          left=Math.min(left,x); right=Math.max(right,x);
          top=Math.min(top,y); bottom=Math.max(bottom,y);
        }
        const ratio=c.width/c.clientWidth;
        return {width:(right-left+1)/ratio, height:(bottom-top+1)/ratio, halo:halo/(ratio*ratio)};
      });
      console.log({width,closeUp});
      assert.ok(closeUp.width>=10 && closeUp.width<=20 && closeUp.height>=20 && closeUp.height<=34,
        "nearby visits share one visible pin at maximum zoom");
      assert.ok(closeUp.halo>1000,"the regional halo remains visible behind the pin");
    }
    assert.equal(reads.length,1);
  }
  assert.deepEqual(errors,[]);
  await page.close();
 }
} finally {await browser.close()}
