// Run against npm run dev:chat. Never submit a task or send analytics.
import assert from 'node:assert/strict'

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const origin = 'http://127.0.0.1:' + Number(process.env.PORT || 3168)
const browser = process.env.CHROME_CHANNEL ? await chromium.launch({channel:process.env.CHROME_CHANNEL}) : await webkit.launch()
try {
  for (const mobile of [false, true]) {
    const errors = []
    const reports = []
    const page = await browser.newPage({
      viewport:mobile ? {width:390,height:844} : {width:1280,height:800},
      isMobile:mobile, hasTouch:mobile, serviceWorkers:'block',
    })
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/api/rag/answer/stream') errors.push('Unexpected task submission')
      if (url.pathname === '/api/browser-errors') reports.push(route.request().postDataJSON())
      if (url.pathname.startsWith('/api/')) return route.fulfill({json:{status:'active'}})
      return route.continue()
    })
    await page.goto(origin+'/?openChat=1&subscriptionPreview=0', {waitUntil:'domcontentloaded'})
    const entry = page.getByRole('button',{name:'New task',exact:true})
    await entry.waitFor()
    if (mobile) await page.evaluate(() => {
      Object.defineProperty(crypto, 'randomUUID', {value:undefined})
      HTMLDialogElement.prototype.showModal = undefined
    })
    else await page.evaluate(() => {
      window.restoreModal = HTMLDialogElement.prototype.showModal
      HTMLDialogElement.prototype.showModal = function () {
        throw new TypeError('showModal failed')
      }
    })
    const panel = page.locator('dialog[open]')
    const input = panel.getByRole('textbox',{name:'Task description'})
    const reader = page.frameLocator('iframe[title="Portfolio reader"]')
    let initialFrames = 0
    page.on('frameattached', frame => {
      if (frame.parentFrame() === page.mainFrame()) initialFrames++
    })
    for (let i=0; i<3; i++) {
      if (mobile) await entry.tap()
      else await entry.click()
      await reader.getByRole('heading',{name:'Yuqi Guo'}).waitFor()
      assert.equal(await panel.evaluate(el => el.hasAttribute('data-fallback')), mobile || i === 0)
      if (!i) {
        assert.equal(initialFrames,1,'New task should mount the reader only once')
        await input.fill('Unsent draft')
        const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/api/browser-errors')
        await page.evaluate(() => {
          const event = new ErrorEvent('error',{error:new TypeError('scrollTop: Unsent draft')})
          window.dispatchEvent(event)
          window.dispatchEvent(event)
        })
        await sent
        await panel.getByRole('button',{name:'Writing',exact:true}).click()
        await reader.locator('.story').first().waitFor()
      }
      assert.equal(await input.inputValue(),'Unsent draft')
      if (i === 0) await page.keyboard.press('Escape')
      else await panel.getByRole('button',{name:'Close workspace'}).click()
      await panel.waitFor({state:'hidden'})
      if (!mobile && !i) await page.evaluate(() => {
        HTMLDialogElement.prototype.showModal = window.restoreModal
        delete window.restoreModal
      })
      assert.equal(await page.locator('#__next[inert], #__chat_widget_root[inert]').count(),0)
    }
    assert.deepEqual(errors,[])
    const expected = [['exception','new-task','scrollTop']]
    if (!mobile) expected.unshift(['workspace-render','new-task','showModal'])
    assert.deepEqual(reports.map(row => [row.kind,row.scope,row.reason]),expected)
    assert.doesNotMatch(JSON.stringify(reports),/Unsent draft/)
    await page.close()
    console.log(mobile ? 'Mobile compatibility' : 'Desktop', 'New task opens, navigates and preserves drafts')
  }
} finally {
  await browser.close()
}
