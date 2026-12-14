import assert from 'node:assert/strict'

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = process.env.CHAT_TEST_URL || 'http://127.0.0.1:3081'
const browser = process.env.CHAT_BROWSER === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 600, hasTouch: width < 600 })
    let turn = 0
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      if (url.pathname.endsWith('/answer/stream')) {
        turn++
        const events = turn === 1 ? [
          { stage: 'sources_found', payload: { sources: [{ title: 'Platform architecture', url: 'https://www.yuqi.site/project/example', snippet: 'Verified architecture excerpt.' }] } },
          { stage: 'related_links', payload: { links: [{ title: 'Related engineering article', url: 'https://www.yuqi.site/blog/example' }] } },
        ] : []
        events.push({ stage: 'answer_final', payload: { answer: `Verified answer ${turn}.`, runId: 'fixture-run-private' } }, { stage: 'done' })
        return route.fulfill({ contentType: 'text/event-stream', body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') })
      }
      if (url.origin !== new URL(base).origin) return route.abort()
      if (url.pathname === '/api/rag/admission') return route.fulfill({ json: { status: 'active' } })
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { items: [], flags: [], peers: [], totals: {} } })
      return route.continue()
    })
    await page.goto(`${base}/?openChat=1&subscriptionPreview=0`, { waitUntil: 'domcontentloaded' })
    const panel = page.locator('#__chat_widget_root .bot-container')
    await panel.waitFor()
    if (width === 390) await page.evaluate(() => document.body.classList.add('dark-skin'))
    const urls = links => links.evaluateAll(nodes => nodes.map(node => node.href))
    const profiles = await urls(page.locator('[aria-label="Social profiles"]').first().locator('a'))
    assert.ok(profiles.length > 0)
    const send = async (question = 'Explain the platform.') => {
      await page.getByRole('textbox', { name: 'Message input', exact: true }).fill(question)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
    }
    await send()
    await panel.getByText('Verified answer 1.', { exact: true }).waitFor()
    // Sources, the run record and copy share one line under the answer; one panel is open at a time.
    const foot = panel.locator('.cw-foot').first()
    const toggle = foot.getByRole('button', { name: /^Sources\s*2$/ })
    const list = foot.locator('ol.cw-sources')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(await list.count(), 0)
    assert.equal(await panel.getByText('Run details', { exact: true }).count(), 0)
    await page.screenshot({ path: `/private/tmp/chat-sources-collapsed-${width}.png` })
    await toggle.focus()
    await page.keyboard.press('Enter')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(await list.isVisible(), true)
    assert.equal(await list.locator('a.cw-source-title').count(), 2)
    const links = foot.locator('.cw-profiles a')
    assert.deepEqual(await urls(links), profiles)
    assert.ok(await links.evaluateAll(nodes => nodes.every(a => a.target === '_blank' && a.relList.contains('noopener') && a.relList.contains('noreferrer'))))
    await links.first().focus()
    await foot.locator('.cw-panel').screenshot({ path: `/private/tmp/chat-profiles-${width}.png` })
    const excerpt = list.getByRole('button', { name: 'Excerpt', exact: true })
    assert.equal(await excerpt.count(), 1, 'only a source that came with an excerpt offers one')
    await excerpt.click()
    assert.equal(await list.locator('blockquote').isVisible(), true)
    assert.equal(await list.locator('blockquote').innerText(), 'Verified architecture excerpt.')
    assert.equal(await foot.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true)
    await page.screenshot({ path: `/private/tmp/chat-sources-expanded-${width}.png` })
    const run = foot.getByRole('button', { name: /^How this answer was produced/ })
    if (await run.count()) {
      await run.click()
      assert.equal(await list.count(), 0, 'opening the record closes the sources')
      await toggle.click()
      assert.equal(await list.isVisible(), true)
    }
    // A run ID that only arrived with the final answer is not a public record of the run.
    assert.equal(await panel.getByText('fixture-run-private', { exact: false }).count(), 0)
    await toggle.click()
    assert.equal(await list.count(), 0)
    await send()
    await panel.getByText('Verified answer 2.', { exact: true }).waitFor()
    assert.equal(await panel.getByRole('button', { name: /^Sources/ }).count(), 1, 'Answers without sources have no empty disclosure')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(await panel.getByRole('button', { name: 'Profiles', exact: true }).count(), 0)
    await send('Who is Yuqi?')
    await panel.getByText('Verified answer 3.', { exact: true }).waitFor()
    await panel.getByRole('button', { name: 'Profiles', exact: true }).click()
    assert.deepEqual(await urls(panel.locator('.cw-profiles a')), profiles)
    assert.equal(await panel.locator('ol.cw-sources').count(), 0)
    console.log(JSON.stringify({ width, profiles: profiles.length, passed: true, liveModelCalled: false }))
    await page.close()
  }
} finally { await browser.close() }
