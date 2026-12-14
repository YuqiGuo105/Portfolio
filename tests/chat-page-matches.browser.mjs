// Local-only integration check. Drive the real SSE reader without talking to a model.
import assert from 'node:assert/strict'
const { webkit } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const origin = new URL(process.env.TEST_ORIGIN || 'http://127.0.0.1:3179/')
assert.ok(['localhost', '127.0.0.1'].includes(origin.hostname))
const browser = await webkit.launch()

try {
  for (const width of [1440, 390, 320]) {
    const mobile = width < 600
    const page = await browser.newPage({viewport:{width, height:mobile ? 844 : 950}, isMobile:mobile,
      hasTouch:mobile, reducedMotion:width === 320 ? 'reduce' : 'no-preference'})
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin !== origin.origin) return route.abort()
      if (url.pathname === '/api/rag/admission') return route.fulfill({json:{status:'active'}})
      if (url.pathname.startsWith('/api/') || req.method() !== 'GET') return route.fulfill({json:{items:[],flags:[],peers:[],totals:{}}})
      return route.continue()
    })
    await page.addInitScript(() => {
      // Empty fixture blog lists put Visitor Insights immediately under the tabs.
      localStorage.setItem("portfolioSubscriptionPrompt:v1", String(Date.now()))
      const oldFetch = window.fetch
      window.healthChecks = 0
      window.fetch = (url, options) => {
        if (new URL(url, location.origin).pathname === '/health') window.healthChecks++
        if (!String(url).endsWith('/answer/stream')) return oldFetch(url, options)
        window.sent = JSON.parse(options.body)
        return Promise.resolve(new Response(new ReadableStream({start(controller) {
          window.emitStage = event => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'))
          window.emitStage({stage:'knowledge_retrieval', status:'started'})
        }}), {headers:{'Content-Type':'text/event-stream'}}))
      }
    })
    await page.goto(new URL('/?subscriptionPreview=0', origin).href, {waitUntil:'domcontentloaded'})
    const launcher = page.locator('#__chat_widget_root .launch-button')
    await launcher.waitFor()
    await page.waitForTimeout(800)
    const box = await launcher.boundingBox()
    assert.ok(box.width > box.height && await launcher.locator('.cw-launch-name').isVisible())
    await launcher.screenshot({path:'/tmp/cw-launch-' + width + '.png'})
    await launcher.click()
    const panel = page.locator('#__chat_widget_root .bot-container')
    await panel.waitFor()
    const layout = await panel.evaluate(el => {
      const input = el.querySelector('textarea.cw-textbox')
      return { header: el.querySelector('.bot-header').offsetHeight,
        composer: el.querySelector('.input-area').offsetHeight,
        inputOverflow: input.scrollHeight - input.clientHeight }
    })
    assert.ok(layout.header <= 66 && layout.composer <= 66 && layout.inputOverflow <= 1, JSON.stringify(layout))
    await page.evaluate(dark => {
      if (dark) document.body.classList.add('dark-skin')
      const root = document.getElementById('about-section')?.parentElement || document.body
      const sample = document.createElement('div')
      sample.style.cssText = 'position:absolute;top:1300px'
      sample.innerHTML = '<p hidden>HiddenOnly</p><p>Software Engineer</p><p>Distributed Systems</p><p>Kafka</p>'
      root.prepend(sample)
      window.originalTerm = sample.querySelectorAll('p')[1].firstChild
    }, width === 390)
    const scroll = await page.evaluate(() => scrollY)
    await panel.getByRole('textbox', {name:'Message input'}).fill('What does Yuqi build with Kafka?')
    await panel.getByRole('button', {name:'Send message'}).click()
    await panel.getByText('Searching the portfolio', {exact:true}).waitFor()
    await panel.locator('.cw-progress-time').waitFor()
    assert.equal(await page.evaluate(() => window.healthChecks), 0)
    assert.equal(await panel.locator('.cw-progress-sources').count(), 0)
    const context = await page.evaluate(() => window.sent.ext.pageContextText)
    assert.ok(context.includes('Software Engineer') && !context.includes('HiddenOnly') && context.length <= 1500)
    const progress = await panel.locator('.cw-preparing').evaluate(el => ({
      wave: getComputedStyle(el.querySelector('.cw-progress-word')).animationName,
      sweep: getComputedStyle(el, '::after').animationName,
      dots: getComputedStyle(el.querySelector('.cw-progress-dots i')).animationName,
      border: getComputedStyle(el).borderTopWidth,
      radius: getComputedStyle(el).borderRadius,
      bottom: el.getBoundingClientRect().bottom,
      composer: document.querySelector('#__chat_widget_root .input-area').getBoundingClientRect().top,
    }))
    assert.equal(progress.dots, width === 320 ? 'none' : 'cw-dot')
    assert.equal(progress.wave, width === 320 ? 'none' : 'waveText')
    assert.equal(progress.sweep, width === 320 ? 'none' : 'cw-wave-sweep')
    assert.equal(progress.border, '1px')
    assert.equal(progress.radius, mobile ? '16px' : '18px')
    assert.ok(progress.bottom <= progress.composer + 1, JSON.stringify(progress))
    await panel.screenshot({path:'/tmp/cw-progress-' + width + '.png'})
    await page.evaluate(() => window.emitStage({stage:'knowledge_retrieval',status:'completed',durationMs:1230}))
    await panel.getByText('Preparing your answer', {exact:true}).waitFor()
    await page.evaluate(() => {
      window.emitStage({stage:'sources_found',payload:{sources:[
        {title:'Architecture',url:'/architecture'},
        {title:'Duplicate',url:'/architecture'},
        {title:'Restricted',url:'/locked',sourceRequiresLogin:true},
      ]}})
    })
    await panel.getByText('1 source found', {exact:true}).waitFor()
    await panel.locator('.cw-progress[data-motion="write"]').waitFor()
    await page.evaluate(() => window.emitStage({stage:'generating',status:'started'}))
    await panel.getByText('Writing the answer', {exact:true}).waitFor()
    assert.equal(await panel.locator('.cw-progress-word').evaluate(el => getComputedStyle(el).animationName), progress.wave)
    const pen = panel.locator('.cw-progress-icon')
    const motion = await pen.evaluate(el => [
      getComputedStyle(el.querySelector('svg')).animationName,
      getComputedStyle(el, '::after').animationName,
    ])
    assert.deepEqual(motion, width === 320 ? ['none', 'none'] : ['cw-write', 'cw-ink'])
    assert.equal(await panel.locator('.cw-progress-dots').count(), 0)
    await panel.screenshot({path:'/tmp/cw-writing-' + width + '.png'})
    await page.evaluate(() => window.emitStage({stage:'answer_delta',payload:{delta:'Yuqi is a Software Engineer.'}}))
    await panel.locator('.cw-turn .cw-md').waitFor()
    assert.equal(await panel.locator('.cw-stream-wave i').first().evaluate(el => getComputedStyle(el).animationName), width === 320 ? 'none' : 'cw-stream-beat')
    assert.equal(await panel.locator('.cw-preparing').count(), 0)
    await page.evaluate(() => window.emitStage({stage:'answer_final',payload:{
      answer:'Yuqi is a **Software Engineer** specializing in distributed systems. He uses Kafka to connect services.'
    }}))
    const links = panel.locator('.cw-page-terms button')
    await links.first().waitFor()
    assert.equal(await links.count(), 3)
    const inline = panel.locator('.cw-inline-term')
    await inline.first().waitFor()
    assert.deepEqual(await inline.allTextContents(), ['distributed systems', 'Kafka'])
    const appearance = await inline.first().evaluate(el => {
      const style = getComputedStyle(el)
      return { fill: style.backgroundColor, weight: Number(style.fontWeight), size: parseFloat(style.fontSize) }
    })
    assert.notEqual(appearance.fill, 'rgba(0, 0, 0, 0)')
    assert.ok(appearance.weight >= 600 && appearance.size >= 16)
    assert.equal(await panel.locator('.cw-working').count(), 0)
    assert.equal(await panel.locator('.cw-turn').evaluate(el => getComputedStyle(el).borderTopWidth), '1px')
    assert.equal(await panel.locator('.cw-turn').evaluate(el => getComputedStyle(el).borderRadius), progress.radius)
    // The first valid reply focuses the *asked* term without minimizing chat.
    await page.waitForFunction(() => scrollY > 100 && (CSS.highlights?.has('cw-page-target') || document.querySelector('.cw-page-target')))
    await page.waitForTimeout(700)
    const match = await panel.evaluate(el => {
      const range = Array.from(CSS.highlights?.get('cw-page-target') || [])[0]
      const fallback = document.querySelector('.cw-page-target')
      const rect = (range || fallback).getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return { text:range?.toString() || fallback.textContent,
        visible:rect.top > document.querySelector('header.header').getBoundingClientRect().bottom &&
          rect.bottom < innerHeight && (rect.right <= box.left || rect.left >= box.right || rect.bottom <= box.top || rect.top >= box.bottom) }
    })
    assert.deepEqual(match, {text:'Kafka', visible:true})
    assert.equal(await panel.locator('[aria-current="location"]').textContent(), 'Kafka')
    assert.ok(await page.evaluate(() => scrollY) > scroll)
    assert.ok(await panel.evaluate(el => el.querySelector('.bot-messages').scrollWidth <= el.querySelector('.bot-messages').clientWidth + 1))
    await panel.screenshot({path:'/tmp/cw-answer-' + width + '.png'})
    await page.keyboard.press('Escape')
    assert.equal(await panel.locator('[aria-current="location"]').count(), 0)
    await panel.locator('.cw-page-terms').getByRole('button',{name:'Software Engineer',exact:true}).click()
    await launcher.waitFor()
    await page.waitForFunction(() => window.scrollY > 100 && (CSS.highlights?.has('cw-page-target') || document.querySelector('.cw-page-target')))
    assert.ok(await page.evaluate(() => window.originalTerm.isConnected && !document.querySelector('.cw-page-highlight')))
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !CSS.highlights?.has('cw-page-target') && !document.querySelector('.cw-page-target'))
    await launcher.click()
    await links.first().waitFor()
    assert.equal(await page.evaluate(() => Boolean(CSS.highlights?.has('cw-page-target') || document.querySelector('.cw-page-target'))), false)
    if (mobile) {
      await inline.last().tap()
    } else {
      await inline.first().focus()
      // macOS WebKit skips buttons with plain Tab unless full keyboard access is enabled.
      await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Tab')
      assert.ok(await inline.last().evaluate(el => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2))
      await page.keyboard.press('Enter')
    }
    await launcher.waitFor()
    await page.waitForFunction(() => CSS.highlights?.has('cw-page-target') || document.querySelector('.cw-page-target'))
    await page.keyboard.press('Escape')
    await launcher.click()
    // If the reader moves the page while waiting, leave it where they put it.
    await panel.getByRole('textbox', {name:'Message input'}).fill('Where is Kafka used?')
    await panel.getByRole('button', {name:'Send message'}).click()
    await panel.locator('.cw-preparing').waitFor()
    await page.evaluate(() => window.scrollTo({top:0, behavior:'instant'}))
    await page.waitForFunction(() => scrollY === 0)
    await page.evaluate(() => window.emitStage({stage:'answer_final',payload:{answer:'Kafka connects services.'}}))
    await panel.locator('[data-fresh] .cw-inline-term').waitFor()
    assert.ok(await page.evaluate(() => scrollY === 0 && !CSS.highlights?.has('cw-page-target') && !document.querySelector('.cw-page-target')))
    // The answer can arrive as a single final payload or grow over multiple deltas.
    const longAnswer = ['Yuqi works at Goldman Sachs.', ...Array.from({length:16}, (_,i) => 'Paragraph ' + (i+1) + ': More details about backend systems and projects.')].join('\n\n')
    const readPosition = () => panel.locator('.bot-messages').evaluate(el => {
      const answer = el.querySelector('.cw-msg-row:last-child .cw-turn')
      return { offset:answer.getBoundingClientRect().top - el.getBoundingClientRect().top,
        top:el.scrollTop, remaining:el.scrollHeight - el.scrollTop - el.clientHeight }
    })
    for (const streamed of [false, true]) {
      await panel.getByRole('textbox', {name:'Message input'}).fill(streamed ? 'Introduce him again' : 'Intro him')
      await panel.getByRole('button', {name:'Send message'}).click()
      await panel.locator('.cw-preparing').waitFor()
      await page.evaluate(({streamed, answer}) => window.emitStage(streamed
        ? {stage:'answer_delta',payload:{delta:answer}}
        : {stage:'answer_final',payload:{answer}}), {streamed,answer:longAnswer})
      const first = panel.locator('[data-fresh] .cw-md > p').first()
      await first.waitFor()
      assert.equal(await first.evaluate(el => getComputedStyle(el).animationName), width === 320 ? 'none' : 'cw-block-in')
      await page.waitForTimeout(450)
      const start = await readPosition()
      assert.ok(start.offset >= 0 && start.offset < 22 && start.remaining > 100, JSON.stringify(start))
      if (!streamed) continue
      await panel.locator('.bot-messages').evaluate(el => { el.scrollTop += 90 })
      await page.waitForTimeout(100)
      const reading = await readPosition()
      assert.ok(reading.top > start.top + 75)
      await page.evaluate(answer => {
        window.emitStage({stage:'answer_delta',payload:{delta:'\n\nMore about Yuqi.'}})
        window.emitStage({stage:'answer_final',payload:{answer:answer + '\n\nMore about Yuqi.'}})
      },longAnswer)
      await panel.locator('[data-fresh] .cw-foot').waitFor()
      await page.waitForTimeout(250)
      assert.ok(Math.abs((await readPosition()).top - reading.top) < 2)
    }
    await panel.getByRole('textbox', {name:'Message input'}).fill('Show the Kafka ingestion project')
    await panel.getByRole('button', {name:'Send message'}).click()
    await panel.getByText('Searching the portfolio', {exact:true}).waitFor()
    await page.evaluate(() => {
      window.emitStage({stage:'knowledge_retrieval',status:'completed'})
      window.emitStage({stage:'generating',status:'started'})
      window.emitStage({stage:'generating',status:'completed'})
      window.emitStage({stage:'output_safety',status:'started'})
    })
    await panel.getByText('Checking the answer', {exact:true}).waitFor()
    assert.equal(await pen.evaluate(el => getComputedStyle(el, '::after').animationName), width === 320 ? 'none' : 'cw-check')
    await panel.screenshot({path:'/tmp/cw-check-' + width + '.png'})
    await page.evaluate(() => window.emitStage({stage:'output_safety',status:'completed'}))
    await panel.getByText('Finishing up', {exact:true}).waitFor()
    await page.evaluate(() => {
      const section = document.querySelector('#tour-projects').closest('section')
      const cards = document.createElement('div')
      for (const title of ['Search', 'TalkNest', 'Other', 'Kafka ingestion']) {
        const link = document.createElement('a')
        link.href = '/work-single/' + title.split(' ')[0]
        link.append(document.createElement('h3'))
        link.firstChild.textContent = title
        cards.append(link)
      }
      section.prepend(cards)
      window.emitStage({stage:'tour_steps', payload:{controls:{start:'Guide to project'},steps:[
        {targetKey:'home.projects',targetId:'ignored',title:'Projects',content:'See project details.'},
      ]}})
      window.emitStage({stage:'sources_found',payload:{sources:[{title:'Kafka ingestion',url:'/work-single/Kafka'}]}})
      window.emitStage({stage:'answer_final',payload:{answer:'Here is the Kafka ingestion project and some travel notes.'}})
    })
    await panel.locator('.cw-page-terms a[href="/work-single/Kafka"]').waitFor()
    assert.ok(await page.evaluate(() => !CSS.highlights?.has('cw-page-target') && !document.querySelector('.cw-page-target')))
    const visitLife = panel.locator('.cw-page-terms a[href="/#tour-life"]')
    await visitLife.click()
    await page.waitForFunction(() => {
      const tab = document.getElementById('tour-life')
      return tab?.getAttribute('aria-selected') === 'true' && Math.abs(tab.getBoundingClientRect().top - 112) < 4
    })
    await launcher.click()
    await panel.getByRole('button', {name:'Guide to project'}).click()
    await page.getByRole('button',{name:'Focus Kafka ingestion',exact:true}).waitFor()
    assert.equal(await page.getByRole('button',{name:'Focus Kafka ingestion',exact:true}).getAttribute('aria-pressed'), 'true')
    assert.equal(await panel.count(), 0)
    assert.deepEqual(errors, [])
    console.log({width, launcher:box, stages:true, matches:true, reopened:true, guided:true})
    await page.close()
  }
} finally { await browser.close() }
