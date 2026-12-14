import { SITE_SECTIONS, SITE_ORIGIN } from "./siteGuide.mjs"

// An overlap is a navigation aid, not evidence that the agent cited the page.
const WORD = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[.-][a-zA-Z0-9]+)*(?:\+\+|#)?/gu
const HAN = /\p{Script=Han}/u
const COMMON = new Set(("a about all also an and answer any are as at be by can click contact experience find for from github has he her here his home how i in is it learn linkedin me more my of on or our page portfolio project projects read see she site some that the their them these they this to view was website what with work you your yuqi guo").split(" "))
const SKIP = 'header, nav, footer, script, style, noscript, template, pre, code, form, button, textarea, select, [contenteditable], [hidden], [inert], [aria-hidden="true"], [role="dialog"], #__chat_widget_root'

function* visibleText() {
  const home = document.getElementById("about-section")?.parentElement
  const root = home || document.querySelector("main") || document.querySelector("article") || document.querySelector(".content") || document.body
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement
    if (!node.data.trim() || !el || el.closest(SKIP) || !el.getClientRects().length) continue
    if (getComputedStyle(el).visibility === "visible") yield node
  }
}

export function readPageText() {
  const lines = new Set()
  let size = 0
  for (const node of visibleText()) {
    const line = node.data.replace(/\s+/g, " ").trim()
    if (line.length < 2 || lines.has(line)) continue
    lines.add(line)
    size += line.length + 1
    if (size >= 1500) break
  }
  return [...lines].join("\n").slice(0, 1500)
}

function* phrases(text) {
  const words = [...text.matchAll(WORD)]
  for (let i = 0; i < words.length; i++) {
    const start = words[i].index
    const han = HAN.test(words[i][0])
    let end = start
    for (let j = i; j < Math.min(words.length, i + (han ? 8 : 4)); j++) {
      if (han !== HAN.test(words[j][0]) || /[^\t ]/.test(text.slice(end, words[j].index))) break
      end = words[j].index + words[j][0].length
      if (end - start > 56) break
      const phrase = text.slice(start, end).replace(/\s+/g, " ")
      yield { phrase, key: phrase.toLowerCase(), start, end, han, length: j - i + 1 }
    }
  }
}

const proseOnly = text => text.slice(0, 12000)
  .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60|\]\([^)]*\)|https?:\/\/\S+/gi, "\n")
  .replace(/\*\*/g, "")

export function matchPageAnswer(answer, pageText, hints = [], question = "") {
  if (!answer || !pageText) return { terms: [], autoTerm: null }
  const preferred = new Set(hints.filter(term => typeof term === "string").map(term => term.trim().toLowerCase()))
  const asked = new Set(Array.from(phrases(question.slice(0, 500)), p => p.key))
  const candidates = new Map()
  for (const { key, phrase, length, han } of phrases(pageText.slice(0, 1500).replace(/https?:\/\/\S+/gi, "\n"))) {
    const hinted = preferred.has(key)
    if (candidates.has(key) || COMMON.has(key) || !/\p{L}/u.test(key)) continue
    if (han) {
      if (length < (hinted ? 2 : 3) || /[我你的了是和在]/.test(key)) continue
    } else {
      if (!hinted && key.split(" ").some(w => COMMON.has(w))) continue
      if (length === 1 && !hinted && !/^(?:[A-Z]{2,}|[A-Z][\w.-]{4,}|C\+\+)$/.test(phrase) && !(asked.has(key) && key.length >= 4)) continue
      if (!hinted && length > 1 && key.length < 7) continue
    }
    // A term in the question beats a secondary concept from the model.
    // Incidental single words can still be clicked, but shouldn't move the page.
    candidates.set(key, {
      phrase,
      automatic: asked.has(key) || hinted || length >= (han ? 4 : 2),
      rank: (asked.has(key) ? 200 : 0) + (hinted ? 100 : 0) + length * 10 + Math.min(key.length, 30) / 4,
    })
  }
  const hits = new Set()
  for (const { key } of phrases(proseOnly(answer))) if (candidates.has(key)) hits.add(key)
  const chosen = []
  for (const key of [...hits].sort((a, b) => candidates.get(b).rank - candidates.get(a).rank)) {
    if (chosen.some(other => other.includes(key) || key.includes(other))) continue
    chosen.push(key)
    if (chosen.length === 3) break
  }
  const best = candidates.get(chosen[0])
  return {
    terms: chosen.map(key => candidates.get(key).phrase),
    autoTerm: best?.automatic ? best.phrase : null,
  }
}

// Transform Markdown text nodes before React renders them. Never nest controls
// in existing links or alter code, formulas, or repeated mentions.
export function inlinePageTerms(terms) {
  return tree => {
    const pending = new Map(terms.slice(0, 2).map(term => [term.toLowerCase(), term]))
    function visit(node) {
      if (!pending.size || !node.children || ["a","button","code","pre","svg","math","mjx-container"].includes(node.tagName)) return
      node.children = node.children.flatMap(child => {
        if (child.type !== "text") { visit(child); return [child] }
        if (!pending.size) return [child]
        const parts = []
        let offset = 0
        for (const {key, start, end} of phrases(child.value)) {
          if (start < offset || !pending.has(key)) continue
          if (start > offset) parts.push({type:"text", value:child.value.slice(offset, start)})
          parts.push({type:"element", tagName:"button", properties:{ value:pending.get(key) },
            children:[{type:"text", value:child.value.slice(start, end)}]})
          pending.delete(key)
          offset = end
          if (!pending.size) break
        }
        if (offset < child.value.length) parts.push({type:"text", value:child.value.slice(offset)})
        return parts
      })
    }
    visit(tree)
  }
}

// Only real public evidence paths or known section anchors can become shortcuts.
export function answerDestinations(answer, sources, pagePath) {
  const links = []
  const keys = new Set(Array.from(phrases(proseOnly(answer)), p => p.key))
  for (const source of sources) {
    if (source?.sourceRequiresLogin || typeof source?.title !== "string" || !source.url) continue
    let url
    try { url = new URL(source.url, SITE_ORIGIN) } catch { continue }
    if (![SITE_ORIGIN, "https://yuqi.site"].includes(url.origin) || url.username || url.password || url.search) continue
    const href = url.pathname
    if (!/^\/(work-single|blog-single|life-blog)\/[\w-]+$/.test(href) || href === pagePath || links.some(link => link.href === href)) continue
    const title = source.title.trim().slice(0, 100)
    const match = [...phrases(title)].filter(p => keys.has(p.key) && !COMMON.has(p.key)
      && !['platform','engineering','system','systems','guide','using','service','services'].includes(p.key)
      && (p.han ? p.length >= 2 : p.key.length >= 4 || /^[A-Z]{2,}$/.test(p.phrase)))
      .sort((a, b) => b.key.length - a.key.length)[0]
    if (match && !links.some(link => link.label.toLowerCase() === match.key)) links.push({ label: match.phrase, href, title })
    if (links.length === 2) return links
  }
  for (const section of SITE_SECTIONS) {
    const topic = section.topics.find(word => keys.has(word) && !['about','role','his','life','message','summary','more','site','portfolio'].includes(word))
    if (topic) {
      const label = section.key === "home.techBlogs" ? "Tech Blogs" : section.label
      links.push({ label, href: section.href, title: label })
    }
    if (links.length === 2) break
  }
  return links
}

const pendingSection = "cw:answer-section"

export function focusAnswerSection(href) {
  const section = SITE_SECTIONS.find(item => item.href === href)
  if (!section) return false
  if (window.location.pathname !== section.route) {
    try { sessionStorage.setItem(pendingSection, href) } catch {}
    return false
  }
  const target = document.getElementById(section.targetId)
  if (!target) return false
  if (target.getAttribute("role") === "tab" && target.getAttribute("aria-selected") !== "true") target.click()
  requestAnimationFrame(() => {
    const top = window.scrollY + target.getBoundingClientRect().top - 112
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    window.scrollTo({top: Math.max(0, top), behavior: reduce ? "instant" : "smooth"})
  })
  return true
}

export function resumeAnswerSection() {
  try {
    const href = sessionStorage.getItem(pendingSection)
    if (!href) return
    sessionStorage.removeItem(pendingSection)
    if (href === window.location.pathname + window.location.hash) focusAnswerSection(href)
  } catch {}
}

let clearTarget

export function clearPageTarget() {
  clearTarget?.()
}

// A wide monitor can show a match beside the chat. On a narrow screen, use
// the exposed strip above or below it, without moving the transcript itself.
function autoScrollTop(rect, panel) {
  const header = document.querySelector("header.header")
  const top = Math.max(0, header?.getBoundingClientRect().bottom || 0) + 20
  const bottom = window.innerHeight - 20
  const box = panel.getBoundingClientRect()
  let start = top, end = bottom
  if (rect.right > box.left - 16 && rect.left < box.right + 16) {
    if (box.top - top >= bottom - box.bottom) end = box.top - 20
    else start = box.bottom + 20
  }
  if (end - start < rect.height + 24) return null
  if (rect.top >= start && rect.bottom <= end) return window.scrollY
  const target = window.scrollY + (rect.top + rect.bottom - start - end) / 2
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight
  const next = Math.max(0, Math.min(target, maxScroll))
  const delta = next - window.scrollY
  if (rect.top - delta < start || rect.bottom - delta > end) return null
  return next
}

// Resolve again on the live page. A previous answer must not scroll a different article.
export function locatePageTerm(term, pathname, panel = null) {
  if (window.location.pathname !== pathname) return false
  const key = term.toLowerCase()
  for (const node of visibleText()) {
    if (!node.data.toLowerCase().replace(/\s+/g, " ").includes(key)) continue
    for (const part of phrases(node.data)) {
      if (part.key !== key) continue
      const range = document.createRange()
      range.setStart(node, part.start)
      range.setEnd(node, part.end)
      const rect = range.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      const top = panel ? autoScrollTop(rect, panel) : window.scrollY + rect.top + (rect.height - window.innerHeight) / 2
      if (top === null) continue
      clearPageTarget()
      const target = node.parentElement
      const registry = window.CSS?.highlights
      if (registry && window.Highlight) registry.set("cw-page-target", new Highlight(range))
      else target.classList.add("cw-page-target")
      const controls = panel?.querySelectorAll("[data-fresh] :is(.cw-inline-term, .cw-page-terms button)")
      const active = controls && Array.from(controls).find(button => button.value === term)
      active?.setAttribute("aria-current", "location")
      const dismiss = event => { if (event.key === "Escape") clearPageTarget() }
      const timer = window.setTimeout(clearPageTarget, 3500)
      clearTarget = () => {
        window.clearTimeout(timer)
        window.removeEventListener("keydown", dismiss)
        registry?.delete("cw-page-target")
        target.classList.remove("cw-page-target")
        active?.removeAttribute("aria-current")
        clearTarget = null
      }
      window.addEventListener("keydown", dismiss)
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      if (Math.abs(top - window.scrollY) > 1) {
        window.scrollTo({ top, behavior: reduce ? "instant" : "smooth" })
      }
      return true
    }
  }
  return false
}
