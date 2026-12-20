// With the local site running: TEST_ORIGIN=http://127.0.0.1:3179 node tests/analytics-dashboard.browser.mjs
import assert from "node:assert/strict";
const { webkit } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3179";
const browser = await webkit.launch();
const countries = ["US","CN","SG","FR","DE","BR","VN","CZ","GB","NL","SE","CA","AU","AE","JP"];
const counts = [2512,240,121,96,64,44,40,28,28,28,28,28,22,18,15];
function summary(range) {
  const n = {"7d":7,"30d":30,"90d":90,all:170}[range];
  return {
    totals:{uniqueVisitors:348, events:7017, pageViews:3412, clicks:n},
    topCountries:countries.map((country,i)=>({country,count:counts[i]})),
    topDevices:[{deviceType:"desktop",count:2364},{deviceType:"bot",count:732},{deviceType:"mobile",count:316}],
    timeSeries:Array.from({length:n},(_,i)=>({bucketTime:new Date(Date.UTC(2026,11,13-n+i)).toISOString(),count:Math.round(120+Math.sin(i*1.4)*60+i%5*20)})),
  };
}
try {
  for (const width of [1440, 738, 390, 320]) {
    const mobile = width < 500;
    const page = await browser.newPage({ viewport:{width, height:mobile ? 844 : 960},isMobile:mobile,hasTouch:mobile });
    const errors = [], reads = [];
    page.on("pageerror", e=>errors.push(e.message));
    page.on("console", e=>{
      if (e.type()==="error" && /hydrat|did not match|server-rendered/i.test(e.text())) errors.push(e.text());
    });
    page.setDefaultTimeout(12000);
    let fail = false, videoReads = 0, failVideos = false;
    await page.route("**/*", route=>{
      const url=new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const range=url.searchParams.get("window");
      if (url.pathname==="/api/analytics/visits/videos") {
        videoReads++;
        if (failVideos) return route.fulfill({status:503});
        const items = range === "90d" ? [] : Array.from({length:10},(_,i)=>({
          id: "video-"+i, title: "Video "+i, plays: 10+i, watchSeconds: 600-i*10, completions: 6,
        }));
        return route.fulfill({json:{window:range, minBucketCount:5, items,
          totals:items.length ? {plays:145,watchSeconds:5550,completions:60} : {}}});
      }
      if (url.pathname==="/api/analytics/visits/summary") {
        return fail ? route.fulfill({status:503}) : route.fulfill({json:summary(range)});
      }
      if (url.pathname==="/api/analytics/visits/markers") {
        reads.push([range,url.searchParams.get("projection")]);
        return route.fulfill({json:[[51,0],[21,34],[41,-111],[24,-105],[45,21],[-2,12],[30,109]].map(([lat,lng])=>({lat,lng,count:20,areaMiles:50}))});
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({json:{items:[],flags:[],peers:[],totals:{}}});
      return route.continue();
    });
    await page.goto(origin+"/analytics",{waitUntil:"domcontentloaded"});
    const button = name=>page.getByRole("button",{name,exact:true});
    const launcher=page.locator("#__chat_widget_root .launch-button");
    async function checkLauncher() {
      const box=await launcher.boundingBox();
      const label=await launcher.locator(".cw-launch-name").boundingBox();
      assert.ok(box.width>box.height*2 && box.height===(width<768?52:62), "same horizontal launcher as home: "+JSON.stringify(box));
      assert.ok(label.width>30 && label.height>10 && box.x>=0 && box.x+box.width<=width, "visible Mr.Pot name and button");
    }
    await launcher.waitFor();
    await checkLauncher();
    const dashboard=page.getByRole("region",{name:"Visitor analytics",exact:true});
    const clicks=dashboard.locator("dt").filter({hasText:"Clicks"}).locator("..").locator("dd");
    const videos=dashboard.getByRole("region",{name:"Video analytics",exact:true});
    const ranking=videos.getByRole("list",{name:"Top videos"});
    const limit=videos.getByRole("combobox");
    const country=dashboard.getByRole("region",{name:"Top countries"});
    const plot=dashboard.getByRole("slider");
    await dashboard.getByText("7 areas").waitFor();
    assert.doesNotMatch(await dashboard.innerText(), /50[- ]mile/i);
    await clicks.getByText("30",{exact:true}).waitFor();
    await ranking.waitFor();
    assert.equal(await ranking.getByRole("link").count(),5);
    assert.equal(await ranking.getByRole("link").first().getAttribute("href"),"/videos?video=video-9&t=0&play=1");
    assert.equal(await videos.getByText("41.4%").count(),1);
    await button("Expand globe").waitFor();
    await page.waitForTimeout(1200);
    assert.deepEqual(errors, []);
    const back = await dashboard.getByRole("link",{name:"Back to dashboard"}).boundingBox();
    const menu = await button("Open menu").boundingBox();
    assert.ok(menu.y + menu.height < back.y, "the header stays clear of the dashboard link");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"no horizontal overflow");
    assert.equal(await country.getByText("73.6%").count(),1);
    const devices=dashboard.getByRole("region",{name:"Devices",exact:true});
    assert.equal(await devices.getByText("69.3%",{exact:true}).count(),1,"devices use page views, not total events");
    assert.equal(await button("30 days").getAttribute("aria-pressed"),"true");
    assert.deepEqual(reads,[["30d","metro50"]]);
    if (process.env.ANALYTICS_SNAPSHOTS) await page.screenshot({path:"/tmp/globe-stats-"+width+".png",fullPage:true});
    await button("Next countries").click();
    await country.getByText("United Kingdom").waitFor();
    await button("Previous countries").click();
    await country.getByText("United States").waitFor();
    await button("Bar chart").click();
    assert.equal(await plot.locator("rect").count(),30);
    if (mobile) await plot.tap({position:{x:5,y:80}});
    else await plot.hover({position:{x:5,y:80}});
    assert.equal(await plot.getAttribute("aria-valuenow"),"0");
    await plot.press("ArrowRight");
    assert.equal(await plot.getAttribute("aria-valuenow"),"1");
    await button("Line chart").click();
    assert.equal(await plot.locator("polyline").count(),1);
    const beforeSorting = videoReads;
    await videos.getByRole("button",{name:"Watch time"}).click();
    assert.match(await ranking.getByRole("link").first().innerText(), /Video 0/);
    for (const k of [10,3]) {
      await limit.selectOption(String(k));
      assert.equal(await ranking.getByRole("link").count(),k);
    }
    assert.equal(videoReads,beforeSorting,"sorting and K changes are local");
    await button("Switch to dark mode").click();
    failVideos=true;
    await button("All time").click();
    await clicks.getByText("170",{exact:true}).waitFor();
    await videos.getByRole("alert").waitFor();
    assert.equal(await ranking.count(),0);
    failVideos=false;
    await videos.getByRole("button",{name:"Retry"}).click();
    await ranking.waitFor();
    assert.equal(await ranking.getByRole("link").count(),3);
    assert.equal(await plot.getAttribute("aria-valuemax"),"169");
    if (process.env.ANALYTICS_SNAPSHOTS) {
      await page.waitForTimeout(850);
      await page.screenshot({path:"/tmp/globe-dark-"+width+".png",fullPage:true});
    }
    await button("90 days").click();
    await clicks.getByText("90",{exact:true}).waitFor();
    await videos.getByText("Not enough plays to report.").waitFor();
    assert.equal(await ranking.count(),0);
    fail=true;
    await button("7 days").click();
    await dashboard.getByRole("alert").waitFor();
    assert.equal(await dashboard.locator("dd").first().textContent(), "\u2014", "no stale number or invented zero");
    fail=false;
    await button("Retry").click();
    await clicks.getByText("7",{exact:true}).waitFor();
    await ranking.waitFor();
    assert.equal(await dashboard.getByRole("alert").count(),0);
    await launcher.click();
    await button("Minimize chat").click();
    await checkLauncher();
    assert.ok(reads.every(([,mode])=>mode==="metro50"));
    assert.deepEqual(errors,[]);
    console.log({width,reads,errors});
    await page.close();
  }
} finally {await browser.close()}
