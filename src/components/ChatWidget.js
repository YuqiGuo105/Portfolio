"use client"

import { createPortal } from "react-dom"
import { Component, useState, useEffect, useRef, useCallback, useMemo, Fragment } from "react"
import { trackWidget } from '../lib/widgetTelemetry'
import { browserDiagnostics } from "../lib/browserDiagnostics"
import { Minus, ArrowUp, ArrowUpRight, LocateFixed, Loader2, ChevronDown, Check, Zap, Brain, Square, PanelsTopLeft } from "lucide-react"
import { supabase } from "../supabase/supabaseClient" // <-- adjust if your path differs
import { useRouter } from "next/router"
import LogInDialog from "../components/LogInDialog"
import MarkdownMessage from "./chat/AnswerMarkdown"
import AnswerFooter from "./chat/AnswerFooter"
import AnswerProgress from "./chat/AnswerProgress"
import { answerDestinations, clearPageTarget, focusAnswerSection, locatePageTerm, matchPageAnswer, readPageText, resumeAnswerSection } from "../lib/chatPageMatches.mjs"
import AttachmentChip from "./chat/AttachmentChip"
import ResearchSteps from "./chat/ResearchSteps"
import { researchRecord, runSteps, runTotals } from "../lib/chatRunSummary.mjs"
import BrowserActionPlan from "./BrowserActionPlan"
import { recordPublicRunEvent } from "../lib/publicRunReplay.mjs"
import { normalizeBrowserPlan } from "../lib/browserActions.mjs"
import { videoIntent, videoMatches } from "../lib/media/videoSearch.mjs"
import VoiceInput from "./VoiceInput"
import MrPotAvatar from "./MrPotAvatar"
import { hasLiveVoiceRoute, isHomePageRoute } from "../lib/chatPagePolicy.mjs"
import { createChatPosition } from "../lib/chatPosition.mjs"
import { AlertCircle, Mic, Plus, Upload, Phone } from "lucide-react"
import { mergeEvidence } from "../lib/chatEvidence.mjs"
import { postSSE } from "../lib/chatStream.mjs"
import { ChatAdmissionNotice, useChatAdmission } from "./chat/ChatAdmission"
import { ChatRequestError, chatRequestError, failAssistantMessage } from "../lib/chatErrors.mjs"
import { applyWebGuidePlan, normalizeWebGuidePlan } from "../lib/webGuide"
import { primeVoiceAudio, releaseVoiceAudio } from "../lib/voice/audioActivation.mjs"
import { UNAVAILABLE_CHAT_CAPABILITIES, normalizeChatCapabilities, DEEP_UNAVAILABLE, ATTACHMENTS_UNAVAILABLE } from "../lib/chatCapabilities.mjs"

import dynamic from "next/dynamic"
const VideoPicks = dynamic(() => import("./chat/VideoPicks"), { ssr: false })
const LiveVoiceCall = dynamic(() => import("./LiveVoiceCall"), { ssr: false })
const AgentWorkspace = process.env.NEXT_PUBLIC_DISABLE_WORKSPACE !== "1"
  ? dynamic(() => import("./chat/Workspace"), {
      ssr: false,
      loading: WorkspaceLoading,
    }) : null
const WorkspaceIntro = AgentWorkspace ? dynamic(() => import("./chat/WorkspaceIntro"), { ssr: false }) : null

function WorkspaceLoading({ error, retry }) {
  useEffect(() => {
    if (error) browserDiagnostics.report("workspace-load", error)
  }, [error])
  return error ? (
    <div role="alert" className="cw-notice">
      Workspace failed to load. <button type="button" className="cw-guide-btn" onClick={retry}>Retry</button>
    </div>
  ) : null
}

// Keep a failed workspace render or mount from taking down the page and chat.
class WorkspaceBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) { this.props.onFailure(error) }
  render() { return this.state.failed ? null : this.props.children }
}
/* ============================================================
   ChatWidget — POST SSE for /api/rag/answer/stream
   + Attachments (2 max, progress bar, chips in msg)
   ✅ Uploads use backend-issued one-time URLs; chat sends opaque attachment IDs.
   ✅ No hard-coded stage list: stages come from backend stream payload
   ============================================================ */

const logger = {
  info: (...a) => console.log("[ChatWidget]", ...a),
  warn: (...a) => console.warn("[ChatWidget]", ...a),
  error: (...a) => console.error("[ChatWidget]", ...a),
}

// ─── Page-context extraction (yuqi.site only) ───────────────────────────────
const ALLOWED_HOSTS = ["yuqi.site", "www.yuqi.site", "localhost", "127.0.0.1"]

function isAllowedHost() {
  if (typeof window === "undefined") return false
  return ALLOWED_HOSTS.some(h => window.location.hostname === h || window.location.hostname.endsWith("." + h))
}

/**
 * Extract generic page context for any route.
 * Returns null if not on an allowed host, or if no meaningful content found.
 * @param {string} routerPathname - Next.js router.pathname (bracket form, e.g. "/work-single/[id]")
 */
function extractPageContext(routerPathname) {
  if (typeof window === "undefined" || !isAllowedHost()) return null

  const pageTitle = document.title || routerPathname
  const text = readPageText()

  if (!text) return null

  return {
    url: window.location.href,
    scrollY: window.scrollY,
    pagePattern: routerPathname,  // e.g. "/work-single/[id]" — stable across all work-single pages
    text,
    pageTitle,
  }
}

/**
 * Parse and extract the [KEYWORDS_EN]...[/KEYWORDS_EN] section from LLM response.
 * Also handles plain "term:" lines at the end of text (not wrapped in tags).
 * Returns { cleanedText, keywords } where keywords is { term: { original, en } }.
 * Handles both "term: Name: explanation" and "term: Name - explanation" formats.
 */
function parseKeywordsEN(text) {
  if (!text) return { cleanedText: text, keywords: {} }
  
  let cleanedText = text
  const keywords = {}
  
  // 1. Try tagged format: [KEYWORDS_EN]...[/KEYWORDS_EN]
  const taggedRegex = /\[KEYWORDS_EN\]([\s\S]*?)\[\/KEYWORDS_EN\]/
  const taggedMatch = text.match(taggedRegex)
  
  if (taggedMatch) {
    const keywordsBlock = taggedMatch[1].trim()
    cleanedText = text.replace(taggedRegex, "").trim()
    
    const lines = keywordsBlock.split("\n").filter(l => l.trim())
    for (const line of lines) {
      // Try colon separator first, then dash
      let colonIdx = line.indexOf(":")
      let separator = ":"
      if (colonIdx < 0) {
        colonIdx = line.indexOf("-")
        separator = "-"
      }
      if (colonIdx > 0) {
        const term = line.slice(0, colonIdx).trim()
        const explanation = line.slice(colonIdx + 1).trim()
        if (term && explanation) {
          keywords[term.toLowerCase()] = { original: term, en: explanation }
        }
      }
    }
    
    // Fallback: comma-separated on single line
    if (Object.keys(keywords).length === 0 && lines.length === 1) {
      const terms = lines[0].split(",").map(t => t.trim()).filter(Boolean)
      for (const term of terms) {
        keywords[term.toLowerCase()] = { original: term, en: term }
      }
    }
  }
  
  // 2. Also strip plain "term:" lines at the end of text (LLM sometimes outputs without tags)
  // Match lines starting with "term:" followed by a name and either colon or dash definition
  // Format: "term: Name - definition" or "term: Name: definition"
  const termLineRegex = /\n\s*term:\s*[^:\-\n]+[\:\-]\s*[^\n]+/gi
  const termMatches = cleanedText.match(termLineRegex)
  if (termMatches) {
    for (const termLine of termMatches) {
      // Parse "term: Name - Definition" or "term: Name: Definition" format
      const withoutPrefix = termLine.replace(/^\n\s*term:\s*/i, "").trim()
      // Find first colon or dash as separator
      const colonIdx = withoutPrefix.indexOf(":")
      const dashIdx = withoutPrefix.indexOf(" - ")
      let sepIdx = -1
      let sepLen = 1
      if (dashIdx >= 0 && (colonIdx < 0 || dashIdx < colonIdx)) {
        sepIdx = dashIdx
        sepLen = 3 // " - " is 3 chars
      } else if (colonIdx >= 0) {
        sepIdx = colonIdx
        sepLen = 1
      }
      if (sepIdx > 0) {
        const term = withoutPrefix.slice(0, sepIdx).trim()
        const explanation = withoutPrefix.slice(sepIdx + sepLen).trim()
        if (term && explanation && !keywords[term.toLowerCase()]) {
          keywords[term.toLowerCase()] = { original: term, en: explanation }
        }
      }
    }
    // Remove all "term:" lines from the displayed text
    cleanedText = cleanedText.replace(termLineRegex, "").trim()
  }
  
  return { cleanedText, keywords }
}

/* ───────── linkify plain URLs ───────── */
const URL_RE = /\bhttps?:\/\/[^\s<]+/gi

function splitTrailingPunct(url) {
  const m = url.match(/^(.*?)([)\].,!?:;。，“”，！？、》》】】]+)?$/)
  return { href: m?.[1] || url, tail: m?.[2] || "" }
}

function renderTextWithLinks(text) {
  const s = String(text || "")
  const out = []
  let last = 0

  s.replace(URL_RE, (match, offset) => {
    const idx = Number(offset)
    if (idx > last) out.push(s.slice(last, idx))

    const { href, tail } = splitTrailingPunct(match)
    out.push(
      <a key={`${idx}-${href}`} href={href} target="_blank" rel="noreferrer noopener" className="chat-link">
        {href}
      </a>,
    )
    if (tail) out.push(tail)

    last = idx + match.length
    return match
  })

  if (last < s.length) out.push(s.slice(last))
  return out
}

const SESSION_TTL_MS = 30 * 60 * 1000

const MAX_FILES_PER_MESSAGE = 2
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const ACCEPTED_UPLOAD_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
])
const ACCEPTED_UPLOAD_EXTENSIONS = ".pdf,.jpg,.jpeg,.png,.webp,.txt,.md,.csv,.json"
const ACCEPTED_UPLOAD_SUFFIXES = new Set(
  ACCEPTED_UPLOAD_EXTENSIONS.split(",").map((value) => value.replace(/^\./, "")),
)

const isAcceptedUpload = (file) => {
  const mimeType = String(file?.type || "").toLowerCase()
  const fileName = String(file?.name || "")
  const extension = fileName.includes(".") ? fileName.split(".").pop().toLowerCase() : ""
  return ACCEPTED_UPLOAD_TYPES.has(mimeType)
    || ((!mimeType || mimeType === "application/octet-stream") && ACCEPTED_UPLOAD_SUFFIXES.has(extension))
}

const isFileTransfer = (transfer) => Array.from(transfer?.types || []).includes("Files")
const attachmentFingerprint = (file) => JSON.stringify([file.name, file.size, file.lastModified])

const storageSafeGet = (key) => {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage.getItem(key)
  } catch (err) {
    logger.warn("localStorage get failed", err)
    return null
  }
}

const storageSafeSet = (key, value) => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(key, value)
  } catch (err) {
    logger.warn("localStorage set failed", err)
  }
}

const storageSafeRemove = (key) => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.removeItem(key)
  } catch (err) {
    logger.warn("localStorage remove failed", err)
  }
  try {
    window.sessionStorage.removeItem(key)
  } catch {}
}

const clearChatPersistence = () => {
  storageSafeRemove("chatMessages")
  storageSafeRemove("chatSessionLastActive")
  storageSafeRemove("chatSessionId")
}


const migrateSessionStorageValue = (key) => {
  if (typeof window === "undefined") return null
  try {
    const legacy = window.sessionStorage.getItem(key)
    if (legacy != null) storageSafeSet(key, legacy)
    return legacy
  } catch {
    return null
  }
}

const readPersistedJson = (key) => {
  const raw = storageSafeGet(key)
  if (raw != null) return safeJsonParse(raw)
  const legacy = migrateSessionStorageValue(key)
  return legacy != null ? safeJsonParse(legacy) : null
}

const isSessionFresh = () => {
  const lastActive = Number(storageSafeGet("chatSessionLastActive") || 0)
  return Number.isFinite(lastActive) && Date.now() - lastActive < SESSION_TTL_MS
}

/** Ensure there's a root container for the chat widget */
const ensureRoot = () => {
  let el = document.getElementById("__chat_widget_root")
  if (!el) {
    el = document.createElement("div")
    el.id = "__chat_widget_root"
    document.body.appendChild(el)
    Object.assign(el.style, {
      position: "fixed",
      bottom: "25px",
      right: "0",
      zIndex: "2147483647",
      pointerEvents: "auto",
    })
  }
  return el
}

/** Fetch with timeout */
async function fetchWithTimeout(resource, options = {}, timeoutMs = 20000) {
  const controller = new AbortController()
  const id = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(resource, { ...options, signal: controller.signal })
    return res
  } finally {
    clearTimeout(id)
  }
}

/** UUID generator */
function generateUUID() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID()
  return ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16),
  )
}

function getOrCreateChatDeviceId() {
  const existing = storageSafeGet("cwDeviceId")
  if (existing) return existing
  const created = generateUUID()
  storageSafeSet("cwDeviceId", created)
  return created
}

function safeJsonParse(s) {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

// Strip [QA], 【QA】, or similar markers from the beginning of content
function stripQAPrefix(text) {
  if (!text) return text
  // Match [QA], 【QA】, [QA], 【QA】, and variations with optional whitespace
  return String(text).replace(/^\s*(\[QA\]|【QA】|\[QA]|【QA】|\[QA：\]|【QA：】)\s*/gi, "")
}

function compactText(s, max = 220) {
  if (s == null) return ""
  const t = String(s)
  return t.length > max ? t.slice(0, max) + "…" : t
}

function safeShort(s, max) {
  return compactText(String(s ?? ""), max).replace(/\s+/g, " ").trim()
}

/* ---------- RAG endpoint helpers ---------- */

function normalizeRagBaseUrl(raw) {
  if (!raw) return ""
  const u = new URL(raw, typeof window !== "undefined" ? window.location.origin : "http://localhost")
  u.hash = ""
  u.search = ""
  // Strip trailing /answer/stream or /answer to get base
  u.pathname = u.pathname.replace(/\/answer(\/stream)?\/?$/, "")
  return u.toString().replace(/\/$/, "")
}

function ragStreamUrl(ragBaseUrl) {
  const u = new URL(ragBaseUrl, window.location.origin)
  // Ensure path ends with /answer/stream
  u.pathname = u.pathname.replace(/\/$/, "") + "/answer/stream"
  return u.toString()
}

function ragAttachmentUrl(ragBaseUrl, suffix) {
  const u = new URL(ragBaseUrl, window.location.origin)
  u.pathname = u.pathname.replace(/\/$/, "") + "/attachments/" + String(suffix || "").replace(/^\/+/, "")
  return u.toString()
}

/* ============================================================
   ✅ No hard-coded stage list: use backend stream fields directly
   ============================================================ */

function extractPayloadText(payload) {
  if (payload == null) return ""
  if (typeof payload === "string") return payload

  if (Array.isArray(payload)) {
    const parts = payload
      .slice(0, 4)
      .map((it) => {
        if (it == null) return ""
        if (typeof it === "string") return it
        if (typeof it === "object") {
          const t = it.content ?? it.preview ?? it.text ?? it.message ?? it.title ?? it.name ?? it.url
          if (t != null && String(t).trim()) return String(t)
          try {
            return JSON.stringify(it)
          } catch {
            return String(it)
          }
        }
        return String(it)
      })
      .filter(Boolean)
    return parts.join("  ·  ")
  }

  if (typeof payload === "object") {
    // Task 1: Enhanced stage information display - handle specific fields
    const enhancedParts = []
    
    // Handle docsFound or docCount fields
    if (payload.docsFound != null) {
      enhancedParts.push(`found ${payload.docsFound} docs`)
    } else if (payload.docCount != null) {
      enhancedParts.push(`found ${payload.docCount} docs`)
    }
    
    // Handle score field
    if (payload.score != null) {
      const scoreVal = typeof payload.score === "number" ? payload.score.toFixed(2) : payload.score
      enhancedParts.push(`score: ${scoreVal}`)
    }
    
    // Handle relevance field
    if (payload.relevance != null) {
      enhancedParts.push(`relevance: ${payload.relevance}`)
    }
    
    // Handle chunks/results count
    if (payload.chunksFound != null) {
      enhancedParts.push(`${payload.chunksFound} chunks`)
    }
    if (payload.resultsCount != null) {
      enhancedParts.push(`${payload.resultsCount} results`)
    }
    if (payload.sourcesFound != null) {
      enhancedParts.push(`${payload.sourcesFound} sources`)
    }
    
    // Handle history hits
    if (payload.historyHits != null) {
      enhancedParts.push(`${payload.historyHits} history hits`)
    }
    if (payload.cacheHit != null) {
      enhancedParts.push(payload.cacheHit ? "cache hit" : "cache miss")
    }
    
    // If we found enhanced fields, return them
    if (enhancedParts.length > 0) {
      return enhancedParts.join("  ·  ")
    }
    
    // Fallback to existing generic extraction logic
    const t = payload.content ?? payload.preview ?? payload.text ?? payload.message ?? payload.title ?? payload.name
    if (t != null && String(t).trim()) return String(t)
    if (payload.ts != null) return `ts=${payload.ts}`
    try {
      return JSON.stringify(payload)
    } catch {
      return String(payload)
    }
  }

  return String(payload)
}

function summarizePayload(payload, max = 180) {
  const t = extractPayloadText(payload)
  return safeShort(t, max)
}

function formatStageTitle(stage, message) {
  const msg = typeof message === "string" ? message.trim() : ""
  if (msg) return msg
  const s = typeof stage === "string" ? stage.trim() : ""
  return s || "Stage"
}

/* ---------- UI bits ---------- */

// The terms an answer turns on, as reported by the agent. One quiet row; no colour code to learn.
function KeyConceptsBar({ concepts }) {
  const terms = [...new Set((concepts || []).map(concept => String(concept?.term || "").trim()).filter(Boolean))]
  if (!terms.length) return null
  return (
    <div className="cw-concepts">
      <span className="cw-concepts-label">Key terms</span>
      <ul className="cw-concepts-list">{terms.map(term => <li key={term} className="cw-concept-badge">{term}</li>)}</ul>
    </div>
  )
}

function AnswerNavigation({ message, disabled, onLocate, onMinimize }) {
  const path = window.location.pathname
  const links = useMemo(() => answerDestinations(message.content,
    mergeEvidence(message.sourceCards, message.relatedLinks), path), [message, path])
  const terms = message.pagePath === path ? message.pageTerms || [] : []
  const local = terms.filter(term => !links.some(link => link.label.toLowerCase() === term.toLowerCase()))
    .slice(0, 3 - links.length)
  const label = links.length ? "Explore" : "On this page"
  const concepts = message.keyConcepts?.filter(item =>
    ![...terms, ...links.map(link => link.label)].some(term => term.toLowerCase() === String(item?.term).toLowerCase()))
  return (
    <>
      {links.length || local.length ? (
        <div className="cw-page-terms" role="group" aria-label={label}>
          <span>{label}</span>
          {links.map(link => (
            <a key={link.href} href={disabled ? undefined : link.href} title={link.title}
              onClick={event => {
                if (disabled || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                if (focusAnswerSection(link.href)) event.preventDefault()
                onMinimize()
              }}>
              {link.label}<ArrowUpRight size={14} aria-hidden="true" />
            </a>
          ))}
          {local.map(term => (
            <button key={term} type="button" value={term} disabled={disabled}
              onClick={() => onLocate(term, path)} title={`Show ${term} on this page`}>
              {term}<LocateFixed size={14} aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
      {concepts?.length > 0 ? <KeyConceptsBar concepts={concepts} /> : null}
    </>
  )
}

function Overlay({ onClick }) {
  return (
    <div
      className="fixed inset-0 z-[2147483646] bg-gray-900/40 backdrop-blur-sm transition-opacity sm:hidden"
      onClick={onClick}
    />
  )
}

/* ---------- Stage names ---------- */

/**
 * Stage registry: add an entry here to support a new stage type.
 * Try the stage identifier first, then the display title for unknown identifiers.
 * `label` names the step in the record under a finished answer; `doing` is the line shown while it runs.
 */
const STAGE_REGISTRY = [
  { match: (s) => /output.safety/.test(s),                         label: "Output safety", doing: "Checking the answer" },
  { match: (s) => /web.research/.test(s),                          label: "Research",      doing: "Researching sources" },
  { match: (s) => /queue|admission/.test(s),                       label: "Queue",         doing: "Waiting for a place" },
  { match: (s) => /(connect|network|transport)/.test(s),            label: "Connection",   doing: "Connecting" },
  { match: (s) => /(safety|policy|guard|verify|check)/.test(s),     label: "Safety check", doing: "Checking the request" },
  { match: (s) => /plan/.test(s),                                   label: "Planning",     doing: "Planning the answer" },
  { match: (s) => /(rout|intent|classif)/.test(s),                  label: "Intent",       doing: "Understanding the question" },
  { match: (s) => /(retriev|search|query|(?:^|\W|_)(kb|rag)(?:$|\W|_))/.test(s), label: "Retrieval", doing: "Searching the portfolio" },
  { match: (s) => /(doc|chunk|embed|index)/.test(s),                label: "Sources",      doing: "Reading the sources" },
  { match: (s) => /(history|memory|context)/.test(s),               label: "Context",      doing: "Recalling the conversation" },
  { match: (s) => /(tool|call|invoke|api|fetch)/.test(s),           label: "Tool call",    doing: "Using a tool" },
  { match: (s) => /(generat|compose|answer|reply|stream|draft)/.test(s), label: "Generation", doing: "Writing the answer" },
  { match: (s) => /(think|reason|reflect|brain)/.test(s),           label: "Reasoning",    doing: "Thinking it through" },
]

const DEFAULT_STAGE_META = { label: "Step", doing: "Preparing your answer" }

function getStageMeta(stage, title) {
  for (const value of [stage, title]) {
    const s = String(value || "").toLowerCase()
    const entry = STAGE_REGISTRY.find(item => item.match(s))
    if (entry) return entry
  }
  return DEFAULT_STAGE_META
}

// An answer that also came with a guide plan keeps its own text; the guide is offered on the
// answer's action line instead of as a card under every reply.
function answerOffersGuide(message) {
  if (!message.showGuideCta || !message.guidePlan) return false
  const content = String(message.content || "").trim()
  return Boolean(content) && content !== String(message.guideCopy || "").trim()
}

// True for a turn that went to the assistant, false for the welcome and other local notes.
function wasRequested(message) {
  return Boolean(message.executionStages?.length || message.publicRunEvents?.length || message.runId || message.sourceCards?.length
    || message.reasoningSteps?.length || message.planPayload?.subtasks?.length)
}

// What the progress line says while an answer is being prepared.
function answerProgress(message, research) {
  // A Deep answer names its own step; that says more than the pipeline stage behind it.
  if (research?.current) return { label: "Research", doing: research.current }
  const active = message.thinkingNow || [...(message.executionStages || [])].reverse().find((step) => !step?.tsEnd)
  if (!active && research) return { label: "Research", doing: "Reviewing the research" }
  if (!active) {
    // The stream can deliver generation start and completion in the same packet.
    const last = getStageMeta(message.executionStages?.at(-1)?.stage).label
    if (last === "Retrieval" && message.sourceCards?.length) return { label: "Preparing", doing: "Preparing your answer" }
    if (last === "Output safety") return { label: "Output safety", doing: "Finishing up" }
  }
  if (active?.toolName) return { label: "Tool call", doing: `Using ${active.toolName}` }
  return getStageMeta(active?.stage, active?.title)
}

function getMrPotState(message) {
  if (!message) return "idle"
  if (message.errorCode) return "error"
  const active = message.thinkingNow || [...(message.executionStages || [])].reverse().find((step) => !step?.tsEnd)
  const stateText = `${active?.stage || ""} ${active?.title || ""} ${active?.status || ""}`.toLowerCase()
  const answerText = String(message.content || "").toLowerCase()

  if (/fail|error|blocked|unavailable/.test(stateText) || (!message.streaming && /could not|isn't reachable|unable to/.test(answerText))) return "error"
  if (message.streaming && message.content) return "speaking"
  if (/retriev|search|query|rag|document|chunk|index/.test(stateText)) return "searching"
  if (/tool|call|invoke|api|fetch/.test(stateText)) return "working"
  if (/connect|network|transport|admit/.test(stateText)) return "listening"
  if (/generate|compose|answer|reply|stream/.test(stateText)) return "speaking"
  if (message.streaming) return "thinking"
  if (message.content) return "success"
  return "idle"
}

/* ----------------- private attachment upload helpers ----------------- */

function prettyStorageError(err) {
  const msg = String(err?.message || err || "")
  if (/unsupported|type|mime/i.test(msg)) return "This file type is not supported."
  if (/size|large|limit/i.test(msg)) return "This file is larger than the 5 MB limit."
  if (/rate/i.test(msg)) return "Too many uploads. Please try again later."
  if (/expired|signature/i.test(msg)) return "The upload permission expired. Please add the file again."
  return msg || "Upload failed. Please try again."
}

async function requestAttachmentUpload({ ragBase, sessionId, deviceId, file }) {
  const response = await fetchWithTimeout(ragAttachmentUrl(ragBase, "upload-url"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CW-Device-Id": deviceId,
    },
    body: JSON.stringify({
      sessionId,
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
    }),
    mode: "cors",
  }, 30000)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || `Upload grant failed (${response.status})`)
  if (!body.attachmentId || !body.uploadUrl) throw new Error("Upload service returned an invalid permission.")
  const uploadUrl = new URL(body.uploadUrl, window.location.origin)
  if (!["https:", "http:"].includes(uploadUrl.protocol) || uploadUrl.username || uploadUrl.password) throw new Error("Invalid upload address.")
  if (window.location.protocol === "https:" && uploadUrl.protocol === "http:") uploadUrl.protocol = "https:"
  return { ...body, uploadUrl: uploadUrl.toString() }
}

function uploadToAgentWithProgress({ uploadUrl, file, onProgress }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", uploadUrl, true)
    xhr.timeout = 60000
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream")

    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return
      const pct = Math.max(0, Math.min(100, Math.round((e.loaded / e.total) * 100)))
      onProgress?.(pct)
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(true)
      else reject(new Error(`Upload failed: ${xhr.status} ${xhr.responseText || ""}`))
    }
    xhr.onerror = () => reject(new Error("Upload failed (network error)"))
    xhr.ontimeout = () => reject(new Error("Upload timed out. Please try again."))
    xhr.onabort = () => reject(new Error("Upload cancelled."))
    xhr.send(file)
  })
}

// A verdict on one answer. Only the run's ID travels: the site reads the answer itself from the
// assistant's own record, and keeps a copy with the verdict.
async function sendAnswerFeedback({ runId, verdict, sessionId }) {
  if (!runId || !sessionId) throw new Error("This answer cannot be rated yet.")
  const response = await fetch("/api/rag/answer/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ runId, verdict, sessionId, page: window.location.pathname }),
    keepalive: true,
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.saved !== true) throw new Error("Your rating could not be saved. Please try again.")
}

async function endAttachmentConversation({ ragBase, sessionId, deviceId }) {
  if (!ragBase || !sessionId) return
  const response = await fetch(ragAttachmentUrl(ragBase, "conversation/end"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CW-Device-Id": deviceId,
    },
    body: JSON.stringify({ sessionId }),
    mode: "cors",
    keepalive: true,
  })
  if (!response.ok) throw new Error(`Attachment cleanup failed (${response.status})`)
}

async function deleteChatAttachment({ ragBase, sessionId, deviceId, attachmentId }) {
  const url = new URL(ragAttachmentUrl(ragBase, encodeURIComponent(attachmentId)), window.location.origin)
  url.searchParams.set("sessionId", sessionId)
  const response = await fetch(url, { method: "DELETE", headers: { "X-CW-Device-Id": deviceId }, keepalive: true })
  if (!response.ok) throw new Error(`Attachment deletion pending (${response.status})`)
}

/* ---------- Attachment UI (CSS only) ---------- */

function ChatWindow({ onMinimize, onDragStart, routerPathname, guideQuestion }) {
  const freshBrowserPlansRef = useRef(new Set())
  const [messages, setMessages] = useState(() => {
    // If the widget has been inactive for a while, start fresh (no old history).
    if (!isSessionFresh()) {
      clearChatPersistence()
      return []
    }
    const saved = readPersistedJson("chatMessages")
    return Array.isArray(saved) ? saved : []
  })

  const [sessionId, setSessionId] = useState(() => {
    const fresh = isSessionFresh()
    let id = storageSafeGet("chatSessionId") || migrateSessionStorageValue("chatSessionId")
    if (!fresh || !id) {
      id = generateUUID()
      storageSafeSet("chatSessionId", id)
    }
    return id
  })
  const [chatDeviceId] = useState(() => getOrCreateChatDeviceId())
  // First come, first served: a place in the chat, or a position in the line for one.
  const { admission, ready: holdsPlace } = useChatAdmission(chatDeviceId)

  const [input, setInput] = useState("")
  useEffect(() => {
    if (guideQuestion?.question) setInput(guideQuestion.question)
  }, [guideQuestion])
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const uploadBusyRef = useRef(false)
  const [fileDragActive, setFileDragActive] = useState(false)
  // Mr. Pot: a short look in answer to something the visitor just did, and a tick per keystroke.
  const [potReaction, setPotReaction] = useState(null)
  const [typingPulse, setTypingPulse] = useState(0)
  const reactPot = useCallback((name) => setPotReaction((current) => ({ name, id: (current?.id || 0) + 1 })), [])
  const fileDragDepthRef = useRef(0)
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false)
  const liveVoiceTriggerRef = useRef(null)
  const liveVoiceAudioRef = useRef(null)
  const liveVoiceWasOpen = useRef(false)
  useEffect(() => {
    if (!liveVoiceOpen) {
      releaseVoiceAudio(liveVoiceAudioRef.current)
      liveVoiceAudioRef.current = null
    }
    if (liveVoiceWasOpen.current && !liveVoiceOpen) liveVoiceTriggerRef.current?.focus({ preventScroll: true })
    liveVoiceWasOpen.current = liveVoiceOpen
  }, [liveVoiceOpen])
  useEffect(() => () => releaseVoiceAudio(liveVoiceAudioRef.current), [])
  const liveVoiceEnabled = (process.env.NEXT_PUBLIC_VOICE_ENABLED === "true" || (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_GEMINI_LIVE_PREVIEW === "true"))
    && hasLiveVoiceRoute(routerPathname)
  const pendingUploadsRef = useRef(new Map())

  useEffect(() => {
    const reset = () => {
      fileDragDepthRef.current = 0
      setFileDragActive(false)
    }
    const preventFileNavigation = (event) => {
      if (!isFileTransfer(event.dataTransfer)) return
      event.preventDefault()
      if (event.type === "drop") reset()
      else event.dataTransfer.dropEffect = "none"
    }
    const leaveWindow = (event) => { if (!event.relatedTarget) reset() }
    window.addEventListener("dragover", preventFileNavigation)
    window.addEventListener("drop", preventFileNavigation)
    window.addEventListener("dragleave", leaveWindow)
    window.addEventListener("dragend", reset)
    window.addEventListener("blur", reset)
    return () => {
      window.removeEventListener("dragover", preventFileNavigation)
      window.removeEventListener("drop", preventFileNavigation)
      window.removeEventListener("dragleave", leaveWindow)
      window.removeEventListener("dragend", reset)
      window.removeEventListener("blur", reset)
    }
  }, [])

  useEffect(() => {
    const pending = pendingUploadsRef.current
    return () => {
      for (const entry of pending.values()) {
        entry.discarded = true
        entry.done?.finally(() => entry.cleanup?.()).catch(() => {})
      }
    }
  }, [])
  // The configured endpoint is fixed. A site health probe cannot select a different chat route.
  const [ragBase] = useState(() =>
    normalizeRagBaseUrl(process.env.NEXT_PUBLIC_ASSIST_API || process.env.NEXT_PUBLIC_RAG_API) || "/api/rag"
  )
  const [errorToast, setErrorToast] = useState("")
  const pendingRatingsRef = useRef(new Set())
  const [pendingRatings, setPendingRatings] = useState({})
  const MODE_KEY = "cw:mode"

  const BLOG_OWNER_EMAIL = "yuqi.guo17@gmail.com"
  // Matches any phrasing that implies blog creation / mutation
  const BLOG_MGMT_INTENT = /\b(create|write|add|update|edit|modify|delete|remove|publish)\b.{0,60}\b(blog|tech\s+blog|life\s+blog|blog\s+post)\b|\b(list|show)\s+(my\s+)?(tech|life)\s+blog/i
  const [mode, setMode] = useState("regular")
  const [capabilities, setCapabilities] = useState(UNAVAILABLE_CHAT_CAPABILITIES)
  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12000)
    // One small, non-model request when the chat opens; fail closed on outage.
    fetch("/api/rag/capabilities", { signal: controller.signal, cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(value => {
        if (controller.signal.aborted) return
        const next = normalizeChatCapabilities(value)
        setCapabilities(next)
        if (next.deep && storageSafeGet(MODE_KEY) === "thinking") setMode("thinking")
      })
      .catch(() => {})
      .finally(() => clearTimeout(timeout))
    return () => { controller.abort(); clearTimeout(timeout) }
  }, [])
  const isThinking = mode === "thinking"
  const [modeOpen, setModeOpen] = useState(false)
  const [workspaceOpen, setWorkspaceOpen] = useState(() => Boolean(AgentWorkspace && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("workspace") === "1"))
  const [taskStatus, setTaskStatus] = useState(null)
  const taskHint = { running: "View running task", paused: "View paused task", manual: "Return to Computer" }[taskStatus]
  const [showLoginDialog, setShowLoginDialog] = useState(false)

  // composer attachments (max 2 per outgoing message)
  const [composerFiles, setComposerFiles] = useState([])
  // { id, attachmentId, file, name, mimeType, sizeBytes, status, progress }

  // --- Desktop resize (PC only) ---
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n))

  const [desktopResizable, setDesktopResizable] = useState(false)
  const DEFAULT_WIDGET_SIZE = { w: 440, h: 500 }
  const getDefaultWidgetSize = () => {
    if (typeof window === "undefined") return DEFAULT_WIDGET_SIZE
    const maxW = Math.min(900, window.innerWidth - 24)
    const maxH = Math.min(DEFAULT_WIDGET_SIZE.h, Math.round(window.innerHeight * 0.62), window.innerHeight - 40)
    return {
      w: clamp(DEFAULT_WIDGET_SIZE.w, 360, maxW),
      h: clamp(DEFAULT_WIDGET_SIZE.h, 420, maxH),
    }
  }

  const [widgetSize, setWidgetSize] = useState(() => getDefaultWidgetSize())

  const resizeRef = useRef({
    active: false,
    dir: "both",
    startX: 0,
    startY: 0,
    startW: widgetSize.w,
    startH: widgetSize.h,
    rafId: 0,
    nextW: widgetSize.w,
    nextH: widgetSize.h,
  })

  const scrollRef = useRef(null)
  const followAnswer = useRef(true)
  const pendingPageMatch = useRef(null)
  const [freshAnswerId, setFreshAnswerId] = useState(null)
  const abortRef = useRef(null)
  // Assistant message ids whose turn was stopped by the user. Any in-flight
  // setStage / finalize call for these ids becomes a no-op so async work that
  // has already kicked off can't redraw the bubble after the user moved on.
  const stoppedAssistantIdsRef = useRef(new Set())
  const fileInputRef = useRef(null)
  const textareaRef = useRef(null)
  const modeWrapRef = useRef(null)
  // Holds the most recent CONFIRMATION_REQUIRED envelope so the next user
  // message can be interpreted as "confirm" / "cancel" without re-classifying.
  const pendingActionRef = useRef(null)
  const touchSession = () => {
    storageSafeSet("chatSessionLastActive", String(Date.now()))
  }

  const resetChatSession = () => {
    pendingPageMatch.current = null
    clearPageTarget()
    // Stop any active stream before wiping.
    if (abortRef.current) {
      try {
        abortRef.current.abort()
      } catch {}
      abortRef.current = null
    }

    const endingSessionId = sessionId
    setVoiceOpen(false)
    setLiveVoiceOpen(false)
    for (const entry of pendingUploadsRef.current.values()) {
      entry.discarded = true
      entry.done?.finally(() => entry.cleanup?.()).catch(() => {})
    }
    pendingUploadsRef.current.clear()
    endAttachmentConversation({
      ragBase,
      sessionId: endingSessionId,
      deviceId: chatDeviceId,
    }).catch((err) => logger.warn("Attachment conversation cleanup request failed", err))

    clearChatPersistence()

    const newId = generateUUID()
    storageSafeSet("chatSessionId", newId)
    storageSafeSet("chatSessionLastActive", String(Date.now()))
    setSessionId(newId)

    setInput("")
    setComposerFiles([])
    setErrorToast("")
    setLoading(false)
    setUploading(false)
    setMessages([])
  }

  const triggerSiteTour = (message, index) => {
    try {
      const previous = messages[index - 1]
      if (message.guidePlan && applyWebGuidePlan(message.guidePlan, {
        start: true, question: previous?.role === "user" ? previous.content : "", sources: message.sourceCards,
      })) return
      if (routerPathname === "/" || window.location.pathname === "/") {
        window.dispatchEvent(new CustomEvent("cw:site-tour:start"))
      } else {
        // 不在首页时先跳转，到达后自动开始 guide
        sessionStorage.setItem("__pending_site_tour", "1")
        window.location.href = "/"
      }
    } catch {}
  }

  useEffect(() => {
    storageSafeSet(MODE_KEY, mode)
  }, [mode])

  function closeModeMenu() {
    setModeOpen(false)
    modeWrapRef.current?.querySelector('[aria-haspopup="menu"]')?.focus({ preventScroll: true })
  }
  function modeKeys(event) {
    if (event.key === "Escape" && modeOpen) {
      event.stopPropagation()
      event.preventDefault()
      closeModeMenu()
      return
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    if (!modeOpen) { setModeOpen(true); return }
    const items = [...modeWrapRef.current.querySelectorAll('[role="menuitemradio"]:enabled')]
    const index = items.indexOf(document.activeElement)
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
    items[next]?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!modeOpen) return
    modeWrapRef.current?.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true })
    const onDown = (e) => {
      const el = modeWrapRef.current
      if (el && !el.contains(e.target)) setModeOpen(false)
    }
    window.addEventListener("mousedown", onDown)
    window.addEventListener("touchstart", onDown)
    return () => {
      window.removeEventListener("mousedown", onDown)
      window.removeEventListener("touchstart", onDown)
    }
  }, [modeOpen])

  useEffect(() => {
    if (errorToast) {
      const timer = setTimeout(() => setErrorToast(""), 3000)
      return () => clearTimeout(timer)
    }
  }, [errorToast])
  // Keep browser history and the backend attachment lease on the same idle window.
  useEffect(() => {
    touchSession()

    const tick = setInterval(() => {
      if (loading || uploading) return
      if (!isSessionFresh()) resetChatSession()
    }, 30 * 1000)

    return () => clearInterval(tick)
  }, [loading, uploading])


  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto"
      const scrollHeight = textareaRef.current.scrollHeight
      const maxHeight = 72
      textareaRef.current.style.height = Math.min(scrollHeight, maxHeight) + "px"
    }
  }, [input])

  useEffect(() => {
    if (messages.length === 0) {
      const chinese = typeof navigator !== "undefined"
        && navigator.language?.toLowerCase().startsWith("zh")
      setMessages([
        {
          id: generateUUID(),
          role: "assistant",
          content: chinese
            ? "欢迎！我可以带你快速浏览网站，也可以直接回答问题。"
            : "Welcome! I can start a quick web guide or answer any questions.",
          showGuideCta: true,
          guideTitle: chinese ? "网页导览" : "Web guide",
          guideCopy: chinese ? "快速了解 Yuqi 的经历、项目、博客与平台面板。" : "Explore Yuqi's background, projects, writing, and live platform dashboard.",
          guideButtonLabel: chinese ? "开始网页导览" : "Start web guide",
        },
      ])
    }
  }, [messages.length])

  useEffect(() => {
    const root = ensureRoot()
    root.style.pointerEvents = "auto"
    return () => {
      root.style.pointerEvents = "none"
    }
  }, [])

  useEffect(() => {
    if (typeof window === "undefined") return

    const mq = window.matchMedia("(min-width: 768px) and (hover: hover) and (pointer: fine)")

    const sync = () => setDesktopResizable(!!mq.matches)
    sync()

    if (mq.addEventListener) mq.addEventListener("change", sync)
    else mq.addListener(sync)

    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", sync)
      else mq.removeListener(sync)
    }
  }, [])

  useEffect(() => {
    if (!desktopResizable) return
    setWidgetSize(getDefaultWidgetSize())
  }, [desktopResizable])

  useEffect(() => {
    storageSafeSet("chatMessages", JSON.stringify(messages))
    storageSafeSet("chatSessionLastActive", String(Date.now()))
  }, [messages])

  // Keep a short turn in view, but never push the opening of a long answer above
  // the reader. ResizeObserver also catches late Markdown, fonts and the composer.
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let lastTop = scroller.scrollTop
    const follow = () => {
      if (!followAnswer.current) return
      const latest = scroller.firstElementChild?.lastElementChild
      const start = latest?.classList.contains("cw-bot")
        ? scroller.scrollTop + latest.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 10
        : scroller.scrollHeight
      scroller.scrollTop = Math.max(0, Math.min(start, scroller.scrollHeight - scroller.clientHeight))
      lastTop = scroller.scrollTop
    }
    const onScroll = () => {
      // A manual scroll in either direction owns the position until the next question.
      if (Math.abs(scroller.scrollTop - lastTop) > 1) followAnswer.current = false
      lastTop = scroller.scrollTop
    }
    follow()
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(follow) : null
    observer?.observe(scroller)
    observer?.observe(scroller.firstElementChild)
    scroller.addEventListener("scroll", onScroll)
    return () => {
      observer?.disconnect()
      scroller.removeEventListener("scroll", onScroll)
    }
  }, [loading])

  // Consume once, after the final Markdown (including its inline buttons) is
  // mounted. History, reopening the window and later resizes never replay it.
  useEffect(() => {
    const match = pendingPageMatch.current
    if (loading || !match) return
    pendingPageMatch.current = null
    const panel = scrollRef.current?.closest(".bot-container")
    if (!panel || panel.inert || document.hidden || !followAnswer.current || match.id !== freshAnswerId) return
    if (window.location.href !== match.url || Math.abs(window.scrollY - match.scrollY) >= 2) return
    locatePageTerm(match.term, match.path, panel)
  }, [loading, freshAnswerId])

  useEffect(
    () => () => {
      if (abortRef.current) {
        try {
          abortRef.current.abort()
        } catch {}
        abortRef.current = null
      }
    },
    [],
  )

  const startResize = (e, dir) => {
    if (!desktopResizable) return
    e.preventDefault()
    e.stopPropagation()

    resizeRef.current = {
      active: true,
      dir,
      startX: e.clientX,
      startY: e.clientY,
      startW: widgetSize.w,
      startH: widgetSize.h,
      rafId: 0,
      nextW: widgetSize.w,
      nextH: widgetSize.h,
    }

    const prevUserSelect = document.body.style.userSelect
    const prevCursor = document.body.style.cursor
    document.body.style.userSelect = "none"
    document.body.style.cursor =
      dir === "w" || dir === "e" ? "ew-resize" : dir === "h" ? "ns-resize" : "nwse-resize"

    const onMove = (ev) => {
      const { startX, startY, startW, startH } = resizeRef.current
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY

      let nextW = startW
      let nextH = startH

      if (dir === "w" || dir === "both") nextW = startW - dx
      if (dir === "e") nextW = startW + dx
      if (dir === "h" || dir === "both") nextH = startH - dy

      const maxW = Math.min(900, window.innerWidth - 24)
      const maxH = Math.min(900, window.innerHeight - 40)

      nextW = clamp(nextW, 360, maxW)
      nextH = clamp(nextH, 420, maxH)

      resizeRef.current.nextW = nextW
      resizeRef.current.nextH = nextH

      if (!resizeRef.current.rafId) {
        resizeRef.current.rafId = window.requestAnimationFrame(() => {
          resizeRef.current.rafId = 0
          setWidgetSize({ w: resizeRef.current.nextW, h: resizeRef.current.nextH })
        })
      }
    }

    const onUp = () => {
      resizeRef.current.active = false
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)

      if (resizeRef.current.rafId) {
        window.cancelAnimationFrame(resizeRef.current.rafId)
        resizeRef.current.rafId = 0
      }

      document.body.style.userSelect = prevUserSelect
      document.body.style.cursor = prevCursor
    }

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  const pickFiles = async (fileList) => {
    const supplied = Array.from(fileList || [])
    if (!supplied.length) return
    if (!capabilities.attachments) { setErrorToast(ATTACHMENTS_UNAVAILABLE); return }
    if (uploadBusyRef.current || loading) {
      setErrorToast(loading ? "Wait for the current response to finish." : "Wait for uploads to finish.")
      return
    }
    const fingerprints = new Set(composerFiles.map((item) => attachmentFingerprint(item.file)))
    const incoming = supplied.filter(file => {
      const key = attachmentFingerprint(file)
      if (fingerprints.has(key)) return false
      fingerprints.add(key)
      return true
    })
    if (!incoming.length) { setErrorToast("This file is already attached."); return }

    const room = MAX_FILES_PER_MESSAGE - composerFiles.length
    if (room <= 0) {
      setErrorToast(`Max ${MAX_FILES_PER_MESSAGE} files per message.`)
      return
    }

    const chosen = incoming.slice(0, room)
    if (incoming.length > room) setErrorToast(`Only ${MAX_FILES_PER_MESSAGE} files per message.`)
    const invalid = chosen.find(
      (file) => !isAcceptedUpload(file)
        || file.size <= 0
        || file.size > MAX_UPLOAD_BYTES,
    )
    if (invalid) {
      setErrorToast(
        invalid.size > MAX_UPLOAD_BYTES
          ? "Each attachment must be 5 MB or smaller."
          : "Supported files: PDF, JPG, PNG, WebP, TXT, Markdown, CSV, and JSON.",
      )
      return
    }

    const newItems = chosen.map((file) => ({
      id: generateUUID(),
      attachmentId: "",
      file,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      status: "uploading",
      progress: 0,
    }))

    uploadBusyRef.current = true
    setComposerFiles((prev) => [...prev, ...newItems])
    setUploading(true)

    try { await Promise.all(
      newItems.map((item) => {
        const entry = { discarded: false }
        pendingUploadsRef.current.set(item.id, entry)
        entry.done = (async () => {
        try {
          const grant = await requestAttachmentUpload({
            ragBase,
            sessionId,
            deviceId: chatDeviceId,
            file: item.file,
          })
          entry.cleanup = () => deleteChatAttachment({ ragBase, sessionId, deviceId: chatDeviceId, attachmentId: grant.attachmentId })
          if (entry.discarded) { await entry.cleanup(); return }
          setComposerFiles((prev) =>
            prev.map((x) =>
              x.id === item.id
                ? { ...x, attachmentId: grant.attachmentId, mimeType: grant.mimeType }
                : x,
            ),
          )
          await uploadToAgentWithProgress({
            uploadUrl: grant.uploadUrl,
            file: item.file,
            onProgress: (pct) => {
              setComposerFiles((prev) => prev.map((x) => (x.id === item.id ? { ...x, progress: pct } : x)))
            },
          })
          setComposerFiles((prev) =>
            prev.map((x) => (x.id === item.id ? { ...x, status: "ready", progress: 100 } : x)),
          )
        } catch (e) {
          await entry.cleanup?.().catch(() => {})
          logger.error("Upload failed", e)
          setComposerFiles((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: "error" } : x)))
          setErrorToast(prettyStorageError(e))
        }
        })()
        return entry.done
      }),
    ) } finally {
      uploadBusyRef.current = false
      setUploading(false)
    }
  }

  const handleFileDrop = (event) => {
    if (!isFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    fileDragDepthRef.current = 0
    setFileDragActive(false)
    const items = Array.from(event.dataTransfer.items || [])
    if (items.some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      setErrorToast("Add individual files, not folders.")
      return
    }
    touchSession()
    void pickFiles(event.dataTransfer.files)
  }

  const removeComposerFile = async (id) => {
    const item = composerFiles.find((file) => file.id === id)
    setComposerFiles((prev) => prev.filter((x) => x.id !== id))
    const entry = pendingUploadsRef.current.get(id)
    pendingUploadsRef.current.delete(id)
    if (entry) {
      entry.discarded = true
      try { await entry.done; await entry.cleanup?.() } catch { setErrorToast("File cleanup is pending a server retry.") }
      return
    }
    if (!item?.attachmentId) return
    try {
      const deleteUrl = new URL(
        ragAttachmentUrl(ragBase, encodeURIComponent(item.attachmentId)),
        window.location.origin,
      )
      deleteUrl.searchParams.set("sessionId", sessionId)
      const response = await fetch(deleteUrl.toString(), {
        method: "DELETE",
        headers: { "X-CW-Device-Id": chatDeviceId },
        mode: "cors",
      })
      if (!response.ok) throw new Error(`Attachment cleanup failed (${response.status})`)
    } catch (err) {
      logger.warn("Attachment cleanup request failed", err)
    }
  }

  // Stages we never want to surface as a "tool call card" — too noisy / not meaningful
  // to the user (lifecycle/heartbeat/init markers). Edit this set to add/remove filters.
  const TRIVIAL_STAGES = new Set([
    "start", "begin", "init", "initialize", "initialized",
    "heartbeat", "ping", "keepalive", "keep_alive",
    "ack", "noop", "open", "close", "connected", "disconnected",
    "answer_delta", "answer_final", "message",
    "complete", "completed", "done", "finished", "finish", "end", "ended", "final", "answer",
  ])
  const isTrivialStage = (stage) => {
    const s = String(stage || "").toLowerCase()
    if (!s) return true
    if (TRIVIAL_STAGES.has(s)) return true
    // catch *_start / *_begin / *_init / *_done / *_complete variants
    if (/(^|_)(start|begin|init|heartbeat|ping|done|complete|completed|end|ended|finish|finished|final)$/.test(s)) return true
    return false
  }

  const setStage = (assistantId, stage, obj = {}) => {
    if (isTrivialStage(stage)) return
    const title = formatStageTitle(stage, obj?.message)
    const keyInfo = summarizePayload(obj?.payload, 180)
    const now = Date.now()
    // Suppress further timeline writes after the user stopped this turn.
    if (stoppedAssistantIdsRef.current.has(assistantId)) return
    const groupKey = [obj?.groupKey, obj?.stageId].find((value) => typeof value === "string" && value) || null
    const isFinal = !!obj?.final || obj?.status === "completed" || obj?.status === "failed"
    const durationMs = Number.isFinite(obj?.durationMs) ? obj.durationMs : undefined
    // Use the browser clock for live elapsed time. Backend and browser clocks
    // may differ; backend durationMs remains the source of truth on completion.
    const localStartedAt = isFinal && durationMs !== undefined ? now - durationMs : now
    const localCompletedAt = isFinal ? now : undefined
    const card = {
      id: `${String(stage || "stage")}-${now}-${Math.random().toString(36).slice(2, 6)}`,
      stage,
      title,
      keyInfo,
      rawPayload: obj?.payload,
      groupKey,
      status: obj?.status || (isFinal ? "completed" : "started"),
      durationMs,
      ts: localStartedAt,
      tsEnd: localCompletedAt,
    }

    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== assistantId) return m
        const rawExisting = Array.isArray(m.executionStages) ? m.executionStages : []
        const existing = rawExisting.map((entry) =>
          entry.stage === "connecting" && !entry.tsEnd
            ? {
                ...entry,
                status: "completed",
                tsEnd: now,
                durationMs: Math.max(0, now - (entry.ts || now)),
              }
            : entry,
        )
        const completeForDisplay = (entry) => {
          if (entry.tsEnd || ["completed", "failed"].includes(entry.status)) return entry
          return {
            ...entry,
            status: "completed",
            tsEnd: now,
            durationMs: Number.isFinite(entry.durationMs)
              ? entry.durationMs
              : Math.max(0, now - (entry.ts || now)),
          }
        }

        // ── Group merge ──────────────────────────────────────────────
        // When a card with the same groupKey exists, update it in place
        // instead of pushing a new one. Lets one logical step (Routing,
        // Tool call) render as a single card with a real start→end
        // duration, and lets the "final" event provide the richer
        // payload (toolName, intent, result) the dropdown needs.
        if (groupKey || isFinal) {
          // Lightweight streams may omit groupKey. Complete the open stage
          // before duplicate suppression, or its old label keeps spinning.
          const idx = groupKey
            ? existing.findIndex((c) => c.groupKey === groupKey)
            : existing.findLastIndex(c => !c.groupKey && !c.tsEnd && c.stage === stage)
          if (idx >= 0) {
            // The backend may emit nested/overlapping stages. Present them as a
            // sequential user-facing timeline: only the newest started stage spins.
            const sequential = isFinal
              ? existing
              : existing.map((entry, entryIdx) => entryIdx === idx ? entry : completeForDisplay(entry))
            const cur = sequential[idx]
            const mergedPayload =
              cur.rawPayload && typeof cur.rawPayload === "object" &&
              obj?.payload && typeof obj.payload === "object" && !Array.isArray(obj.payload)
                ? { ...cur.rawPayload, ...obj.payload }
                : (obj?.payload !== undefined ? obj.payload : cur.rawPayload)
            const merged = {
              ...cur,
              title: title || cur.title,
              keyInfo: summarizePayload(mergedPayload, 180) || cur.keyInfo,
              rawPayload: mergedPayload,
              stage,
              status: card.status,
              durationMs: durationMs ?? cur.durationMs,
              tsEnd: isFinal ? now : cur.tsEnd,
            }
            const next = [...sequential]
            next[idx] = merged
            const active = [...next].reverse().find((entry) => !entry.tsEnd)
            return {
              ...m,
              thinkingNow: isFinal ? (active || null) : merged,
              executionStages: next,
            }
          }
        }

        // A newly surfaced stage becomes the sole active step. Earlier stages
        // remain visible as completed and are corrected by later final events.
        const sequential = isFinal ? existing : existing.map(completeForDisplay)
        const last = sequential[sequential.length - 1]
        // De-dupe: skip if previous card has the same stage + title (avoids repeated steps)
        const isDup = last && last.stage === stage && last.title === title
        const next = isDup ? sequential : [...sequential, card]
        const active = [...next].reverse().find((entry) => !entry.tsEnd)
        return {
          ...m,
          thinkingNow: isFinal ? (active || null) : card,
          executionStages: next,
        }
      }),
    )
  }

  const clearStage = (assistantId) => {
    const now = Date.now()
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== assistantId) return m
        const existing = Array.isArray(m.executionStages) ? m.executionStages : []
        const closed = existing.map((entry) => entry.tsEnd ? entry : { ...entry, tsEnd: now })
        return { ...m, thinkingNow: null, executionStages: closed }
      }),
    )
  }

  const finalizeAssistant = (assistantId, rawFinal, onFinal) => {
    // If the user already stopped this turn, swallow any late finalize
    // attempts so partial RAG content can't overwrite the "Stopped." bubble.
    if (stoppedAssistantIdsRef.current.has(assistantId)) return
    const finalContent = String(rawFinal || "")

    setMessages((prev) =>
      prev.map((m) =>
        m.id === assistantId ? { ...m, content: finalContent, isHtml: false, streaming: false, thinkingNow: null, planPayload: m.planPayload } : m,
      ),
    )

    onFinal?.(finalContent)
  }

  const startRagSSE = async ({ question, attachments, assistantId, onFinal, requestMode, currentSessionId, pageContext, userEmail, conversationHistory, pendingActionId }) => {
    const streamUrl = ragStreamUrl(ragBase)

    const controller = new AbortController()
    abortRef.current = controller

    let answerBuf = ""
    let finalized = false
    let pendingAutoGuide = null
    let hasGuide = false
    let guideSources = []
    let conceptHints = []
    
    // Map frontend mode to backend mode string
    const backendMode = requestMode === "thinking" ? "DEEPTHINKING" : "FAST"

    const body = {
      question,
      sessionId: currentSessionId,
      mode: backendMode,
      scopeMode: requestMode === "thinking" ? "GENERAL" : "OWNER_ONLY",
      ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
      // Send pageContext inside ext map — no backend schema change needed
      ...(pageContext ? { ext: { currentPageUrl: pageContext.url, currentPagePattern: pageContext.pagePattern, pageContextText: pageContext.text, pageTitle: pageContext.pageTitle } } : {}),
      ...(userEmail ? { userEmail } : {}),
      // Multi-turn: last 6 turns so Gemini can resolve pronouns / follow-ups.
      ...(Array.isArray(conversationHistory) && conversationHistory.length > 0
        ? { conversationHistory }
        : {}),
      // Backend confirmation of a previously staged pending action.
      ...(pendingActionId ? { pendingActionId } : {}),
    }

    try {
    await postSSE(streamUrl, body, {
      signal: controller.signal,
      timeoutMs: requestMode === "thinking" ? 180000 : 90000,
      deviceId: chatDeviceId,
      onEvent: (evt) => {
        if (stoppedAssistantIdsRef.current.has(assistantId) || finalized) return false
        const obj = safeJsonParse(evt.data) || {}
        const stage = obj.stage || evt.event || "message"
        if (obj.status && !["answer_delta", "answer_final"].includes(stage)) {
          setMessages(prev => prev.map(m => m.id === assistantId
            ? { ...m, publicRunEvents: recordPublicRunEvent(m.publicRunEvents, { ...obj, stage }) } : m))
        }
        if (stage === "browser_actions") {
          const browserPlan = normalizeBrowserPlan(obj.payload)
          if (browserPlan) {
            freshBrowserPlansRef.current.add(assistantId)
            setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, browserPlan } : m))
          }
          return
        }
        if (stage === "done") return false
        if (stage === "error") throw chatRequestError(obj.payload || obj)
        if (stage === "run_metadata" && /^[0-9a-f-]{36}$/i.test(obj.payload?.runId || "")) {
          setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, runId: obj.payload.runId } : m))
          return
        }

        if (stage === "answer_delta") {
          // Backend sends { payload: { delta: "..." } }
          const delta = typeof obj.payload?.delta === "string" ? obj.payload.delta : ""
          if (delta) {
            answerBuf += delta
            // Strip [QA] prefix markers and [KEYWORDS_EN] section before displaying
            let cleanContent = stripQAPrefix(answerBuf)
            // Hide [KEYWORDS_EN]...[/KEYWORDS_EN] and partial tags during streaming
            cleanContent = cleanContent.replace(/\[KEYWORDS_EN\][\s\S]*?(\[\/KEYWORDS_EN\]|$)/g, "").trim()
            // Hide plain "term:" lines (LLM sometimes outputs without tags) - handles both ":" and " - " separators
            cleanContent = cleanContent.replace(/\n\s*term:\s*[^:\-\n]+[\:\-][^\n]*/gi, "").trim()
            setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, content: cleanContent, streaming: true } : m)))
          }
          // Don't update stage display for answer_delta - just accumulate content
          return
        }

        if (stage === "answer_final") {
          finalized = true
          clearStage(assistantId)
          // Backend sends { payload: { answer: "...", responseType, pendingActionId, targetTool } }
          const rawFinalAnswer = typeof obj.payload?.answer === "string" ? obj.payload.answer : answerBuf
          // Strip [QA] prefix markers from final answer
          const strippedQA = stripQAPrefix(rawFinalAnswer)

          // Backend may return a pendingActionId when a tool needs user
          // confirmation before executing. Stash it so the next user
          // message ("confirm" / "cancel") can be forwarded via the same
          // SSE endpoint with pendingActionId + confirm flags.
          const backendPendingId = obj.payload?.pendingActionId
          const backendResponseType = obj.payload?.responseType
          if (backendPendingId && backendResponseType === "CONFIRMATION_REQUIRED") {
            pendingActionRef.current = {
              id: backendPendingId,
              tool: obj.payload?.targetTool || "tool",
              ts: Date.now(),
            }
          } else if (pendingActionId) {
            pendingActionRef.current = null
          }
          
          // Parse and extract [KEYWORDS_EN] section (bilingual keyword explanations)
          const { cleanedText: finalAnswer, keywords: keywordsEN } = parseKeywordsEN(strippedQA)
          if (pageContext?.text && obj.payload?.pageRelevance !== false) {
            const path = new URL(pageContext.url).pathname
            const { terms, autoTerm } = matchPageAnswer(finalAnswer, pageContext.text, [...Object.keys(keywordsEN), ...conceptHints], question)
            if (terms.length) {
              setMessages(prev => prev.map(m => m.id === assistantId
                ? { ...m, pageTerms: terms, pagePath: path } : m))
            }
            const hasAction = hasGuide || freshBrowserPlansRef.current.has(assistantId) || pendingActionId || backendPendingId
            if (autoTerm && !hasAction && !controller.signal.aborted) {
              pendingPageMatch.current = { id: assistantId, term: autoTerm, path, url: pageContext.url, scrollY: pageContext.scrollY }
            }
          }
          finalizeAssistant(assistantId, finalAnswer, onFinal)
          if (pendingAutoGuide) {
            const guideToStart = pendingAutoGuide
            pendingAutoGuide = null
            // Keep the verified answer visible before a guide can navigate.
            setTimeout(() => {
              try { applyWebGuidePlan(guideToStart, { start: true, question, sources: guideSources }) }
              catch (error) { logger.warn("Web guide could not open", error?.message) }
            }, 250)
          }

          return false
        }

        // Handle reasoning_step (DeepThinking plan/verify steps)
        if (stage === "reasoning_step") {
          const { label, detail, completed } = obj.payload || {}
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m
              const existing = Array.isArray(m.reasoningSteps) ? m.reasoningSteps : []
              let updatedSteps
              if (completed) {
                const lastIdx = [...existing].reverse().findIndex((s) => s.label === label)
                if (lastIdx >= 0) {
                  const realIdx = existing.length - 1 - lastIdx
                  updatedSteps = existing.map((s, i) => (i === realIdx ? { ...s, completed: true, detail } : s))
                } else {
                  updatedSteps = [...existing, { label, detail, completed: true }]
                }
              } else {
                updatedSteps = [...existing, { label, detail, completed: false }]
              }
              return { ...m, reasoningSteps: updatedSteps }
            })
          )
          return
        }

        // Handle tour_steps (WebGuide AI tour)
        if (stage === "tour_steps") {
          const guidePlan = normalizeWebGuidePlan(obj.payload)
          if (guidePlan) {
            hasGuide = true
            setMessages((prev) =>
              prev.map((m) => (m.id !== assistantId ? m : {
                ...m,
                tourSteps: guidePlan.steps,
                guidePlan,
                showGuideCta: !guidePlan.autoStart,
                guideTitle: guidePlan.language === "zh" ? "网页导览" : "Web guide",
                guideCopy: guidePlan.responseMessage,
                guideButtonLabel: guidePlan.controls.start,
              }))
            )
            try {
              applyWebGuidePlan(guidePlan, { start: false })
              if (guidePlan.autoStart) pendingAutoGuide = guidePlan
            } catch (error) {
              logger.warn("Web guide could not open", error?.message)
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, showGuideCta: true } : m))
            }
          }
          return
        }

        // Handle key_concepts (from extract_key_concepts tool)
        if (stage === "key_concepts") {
          const concepts = obj.payload?.concepts
          if (Array.isArray(concepts) && concepts.length > 0) {
            conceptHints = concepts.map(item => item?.term)
            setMessages((prev) =>
              prev.map((m) => (m.id !== assistantId ? m : { ...m, keyConcepts: concepts }))
            )
          }
          return
        }

        // Handle sources_found — attach source cards to assistant message
        if (stage === "sources_found") {
          const sources = obj.payload?.sources
          if (Array.isArray(sources) && sources.length > 0) {
            guideSources = mergeEvidence(guideSources, sources)
            setMessages((prev) =>
              prev.map((m) => (m.id !== assistantId ? m : { ...m, sourceCards: mergeEvidence(m.sourceCards || [], sources) }))
            )
          }
          return
        }

        // Handle related_links — attach dynamic content suggestions to assistant message
        if (stage === "related_links") {
          const links = obj.payload?.links
          if (Array.isArray(links) && links.length > 0) {
            setMessages((prev) =>
              prev.map((m) => (m.id !== assistantId ? m : { ...m, relatedLinks: links }))
            )
          }
          return
        }

        // Handle tool_call_start — show tool invocation card
        if (stage === "tool_call_start") {
          const { toolName, args, callId } = obj.payload || {}
          if (toolName) {
            const now = Date.now()
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m
                const existing = Array.isArray(m.toolCards) ? m.toolCards : []
                const card = {
                  id: callId || `tc-${now}`,
                  stage: "tool_call_start",
                  title: toolName,
                  keyInfo: args ? String(args).slice(0, 120) : "",
                  rawPayload: obj.payload,
                  ts: now,
                  toolName,
                  callId,
                }
                return {
                  ...m,
                  thinkingNow: card,
                  toolCards: [...existing, card],
                }
              })
            )
          }
          return
        }

        // Handle tool_call_result — update the matching tool card with latency
        if (stage === "tool_call_result") {
          const { toolName, callId, latencyMs, status } = obj.payload || {}
          const now = Date.now()
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m
              const existing = Array.isArray(m.toolCards) ? m.toolCards : []
              const updated = existing.map((c) => {
                if (c.callId && c.callId === callId) {
                  return {
                    ...c,
                    tsEnd: Number.isFinite(latencyMs) ? c.ts + latencyMs : now,
                    durationMs: Number.isFinite(latencyMs) ? latencyMs : undefined,
                    keyInfo: latencyMs ? `${latencyMs}ms · ${status || "done"}` : (status || "done"),
                  }
                }
                return c
              })
              return { ...m, thinkingNow: null, toolCards: updated }
            })
          )
          return
        }

        // Handle intent_decided — emit as a regular stage card (dev info)
        if (stage === "intent_decided") {
          const { useRAG, ragScope, toolHints, reasoning } = obj.payload || {}
          const info = [useRAG ? `RAG:${ragScope || "auto"}` : "no-RAG", toolHints?.length ? `tools:${toolHints.join(",")}` : null].filter(Boolean).join(" · ")
          setStage(assistantId, "intent_decided", { message: `Intent: ${info}`, payload: obj.payload })
          return
        }

        // The plan a Deep answer made; shown while it works and kept in the record under the answer.
        if (stage === "deep_plan_done") {
          if (obj.payload?.subtasks) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      planPayload: {
                        subtasks: obj.payload.subtasks,
                        status: obj.payload.status,
                        subtaskCount: obj.payload.subtaskCount,
                        displayType: obj.payload.displayType,
                      },
                    }
                  : m,
              ),
            )
          }
        }

        // Task 2: Ensure all stages including History/redis are processed
        // Do not filter out any stage names - pass all to setStage
        setStage(assistantId, stage, obj)
      },
    })

    if (!finalized) {
      throw new ChatRequestError("RESPONSE_INCOMPLETE")
    }
    } catch (error) {
      if (!finalized) throw error
      logger.warn("Stream cleanup failed after answer_final", error?.message || error)
    } finally {
      clearStage(assistantId)
      setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, streaming: false, thinkingNow: null } : m))
      if (abortRef.current === controller) {
        abortRef.current = null
        setLoading(false)
      }
    }
  }

  /**
   * Manifest-driven intent router.
   *
   * Calls /api/intent/route — Gemini structured classifier + deterministic
   * validator + Supabase-backed tool manifest. Returns a normalized
   * RouteDecision the rest of sendMessage can switch on:
   *
   *   { routeKind: "KB_QA" | "MCP_TOOL" | "GENERAL_CHAT" | "CLARIFICATION_NEEDED",
   *     targetTool, toolArguments, missingArguments,
   *     riskLevel, requiresConfirmation, requiredRole,
   *     normalizedQuery, clarificationQuestion, language, confidence,
   *     trace: { ... } }
   *
   * This replaces the old `looksLikeAction()` regex gate AND the
   * agent-service pre-classifier on the hot path. The widget never
   * inlines tool keywords or per-language verb tables — the manifest
   * is the single source of truth for what tools exist.
   *
   * On any failure (network, timeout, malformed JSON), we degrade to
   *   { routeKind: "KB_QA" }
   * so the user always gets an answer.
   */
  const ROUTER_TIMEOUT_MS = 5000
  const callIntentRouter = async ({ question, assistantId, recentMessages, currentSessionId }) => {
    setStage(assistantId, "intent_classify", {
      message: "Routing",
      payload: { utterance: (question || "").slice(0, 200) },
      groupKey: "intent_route",
      final: false,
    })

    const ctrl = new AbortController()
    abortRef.current = ctrl
    const timer = setTimeout(() => { try { ctrl.abort() } catch {} }, ROUTER_TIMEOUT_MS)
    let decision = null
    try {
      const res = await fetch("/api/intent/route", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          input: question,
          conversationId: currentSessionId || null,
          recentMessages: Array.isArray(recentMessages) ? recentMessages.slice(-6) : [],
        }),
        signal: ctrl.signal,
      })
      decision = await res.json().catch(() => null)
      if (!res.ok || !decision || !decision.routeKind) {
        throw new Error(`router HTTP ${res.status}`)
      }
    } catch (err) {
      logger.warn("Intent router failed:", err?.message || err)
      decision = {
        routeKind: "KB_QA",
        targetTool: null,
        toolArguments: {},
        missingArguments: [],
        riskLevel: "READ_ONLY",
        requiresConfirmation: false,
        requiredRole: null,
        normalizedQuery: question,
        clarificationQuestion: null,
        language: "en",
        confidence: 0,
        trace: { error: err?.message || String(err), fallback: "KB_QA" },
      }
    } finally {
      clearTimeout(timer)
    }

    // Always record the decision in the timeline so the chain stays visible.
    const routeMsg = (() => {
      const t = decision.trace?.latencyMs ? ` (${decision.trace.latencyMs}ms)` : ""
      switch (decision.routeKind) {
        case "KB_QA":                 return `Routing: KB_QA → local RAG${t}`
        case "GENERAL_CHAT":          return `Routing: GENERAL_CHAT → local RAG${t}`
        case "CLARIFICATION_NEEDED":  return `Routing: CLARIFICATION_NEEDED${decision.targetTool ? ` (${decision.targetTool})` : ""}${t}`
        case "MCP_TOOL":              return `Routing: MCP_TOOL → ${decision.targetTool}${t}`
        default:                      return `Routing: ${decision.routeKind}${t}`
      }
    })()
    setStage(assistantId, "intent_decided", {
      message: routeMsg,
      payload: {
        intent: decision.routeKind,
        tool: decision.targetTool,
        // toolName names the step in the record under the answer
        toolName: decision.targetTool || undefined,
        route: decision.routeKind,
        toolArguments: decision.toolArguments,
        missingArguments: decision.missingArguments,
        riskLevel: decision.riskLevel,
        requiresConfirmation: decision.requiresConfirmation,
        confidence: decision.confidence,
        normalizedQuery: decision.normalizedQuery,
        trace: decision.trace,
      },
      groupKey: "intent_route",
      final: true,
    })

    return decision
  }

  /**
   * Fast-mode MCP pre-classifier.
   *
   * Calls the portfolio-agent-service via the Next.js /api/agent/intent proxy.
   * The agent returns a structured IntentResponse envelope; this helper
   * renders it into the assistant bubble and tells the caller whether the
   * RAG fallback should still run.
   *
   * Return value:
   *   { handled: true }            — Envelope was rendered. Skip RAG.
   *   { handled: false }           — Either GENERAL_CHAT or ERROR.
   *                                  Fall through to existing RAG flow.
   */

  /**
   * Inline handler for analytics.get_visitor_summary / analytics.get_top_pages.
   *
   * Fetches the public analytics proxy, then PASSES THE RAW DATA + original
   * question through the existing RAG/LLM stream so the model can summarise
   * it in whatever language the user asked in — no hardcoded strings.
   *
   * Returns true when handled (skip RAG); throws AbortError if stopped.
   */
  const handleAnalyticsTool = async ({
    toolName, args, assistantId,
    originalQuestion, onFinal, requestMode, currentSessionId, pageContext, userEmail,
  }) => {
    const days = Math.max(7, parseInt(args?.days || "7") || 7)

    const TOOL_GROUP = "tool_analytics"
    setStage(assistantId, "tool_call", {
      message: "Tool call",
      payload: { toolName, days },
      groupKey: TOOL_GROUP,
      final: false,
    })

    const ctrl = new AbortController()
    abortRef.current = ctrl

    let data
    try {
      const res = await fetch(`/api/analytics/visits/summary?days=${days}`, {
        method: "GET",
        signal: ctrl.signal,
      })
      data = await res.json().catch(() => ({}))

      setStage(assistantId, "tool_call", {
        message: "Tool call",
        payload: { toolName, days, result: res.ok ? "ok" : `HTTP ${res.status}` },
        groupKey: TOOL_GROUP,
        final: true,
      })

      if (!res.ok) {
        clearStage(assistantId)
        finalizeAssistant(assistantId,
          "⚠️ Unable to fetch analytics data right now. Try again in a moment.")
        return true
      }
    } catch (err) {
      if (err?.name === "AbortError") throw err
      clearStage(assistantId)
      finalizeAssistant(assistantId, "⚠️ Analytics service unreachable.")
      return true
    }

    // Hand the raw data + original question to the LLM stream so it formats
    // the response in the user's own language (no hardcoded labels).
    const augmented = [
      originalQuestion,
      ``,
      `[Live site analytics — last ${days} days]:`,
      "```json",
      JSON.stringify(data, null, 2),
      "```",
      ``,
      `Summarise the key metrics above clearly and concisely. Respond in the SAME LANGUAGE as the user's question. Focus on total events, page views, clicks, and top locations if available. Do NOT repeat the raw JSON.`,
    ].join("\n")

    await startRagSSE({
      question: augmented,
      attachments: [],
      assistantId,
      onFinal,
      requestMode,
      currentSessionId,
      pageContext,
      userEmail,
      conversationHistory: [],
    })
    return true
  }

  const tryAgentIntent = async ({ question, assistantId, currentSessionId, pageContext, body, recentMessages }) => {
    let bearer = null
    try {
      const { data: { session } } = await supabase.auth.getSession()
      bearer = session?.access_token || null
    } catch {}

    // Surface the executor call in the logic-chain timeline. The router
    // (callIntentRouter) has already decided this is MCP_TOOL — now we're
    // asking the agent service to actually run it.
    setStage(assistantId, "tool_invoke", {
      message: "Tool: invoking agent service",
      payload: {
        utterance: (question || "").slice(0, 200),
        signedIn: !!bearer,
        ...(pageContext?.pagePattern ? { page: pageContext.pagePattern } : {}),
      },
    })

    const reqBody = body || {
      sessionId: currentSessionId,
      utterance: question,
      recentMessages: Array.isArray(recentMessages) ? recentMessages.slice(-6) : [],
      ...(pageContext
        ? {
            pageContext: {
              url: pageContext.url,
              pagePattern: pageContext.pagePattern,
              pageTitle: pageContext.pageTitle,
            },
          }
        : {}),
    }

    // Hard cap the classifier call. The agent can cold-start or its upstream
    // MCP gateway can 502 for ~20+ seconds — we never want the user staring
    // at a "Pre-classifying intent" spinner that long. If it exceeds this
    // budget, abort and fall through to the RAG path immediately. The badge
    // in the timeline will record the timeout so it's still visible.
    const INTENT_TIMEOUT_MS = 4000
    let env
    let timedOut = false
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const timer = setTimeout(() => {
      timedOut = true
      try { ctrl.abort() } catch {}
    }, INTENT_TIMEOUT_MS)
    try {
      const res = await fetch("/api/agent/intent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(reqBody),
        signal: ctrl.signal,
      })
      env = await res.json().catch(() => null)
      if (!res.ok || !env) {
        logger.warn("Agent intent proxy returned", res.status, env)
        setStage(assistantId, "tool_invoke_result", {
          message: `Tool: agent HTTP ${res.status} → falling back to KB`,
          payload: { result: "ERROR", httpStatus: res.status },
        })
        return { handled: false }
      }
    } catch (err) {
      // Network / proxy / abort failure — let RAG handle it silently but
      // surface the reason in the timeline.
      const reason = timedOut
        ? `timed out after ${INTENT_TIMEOUT_MS}ms`
        : err?.message || String(err)
      logger.warn("Agent intent proxy failed:", reason)
      setStage(assistantId, "tool_invoke_result", {
        message: `Tool: ${timedOut ? "agent timed out" : "agent unreachable"} → falling back to KB`,
        payload: { result: timedOut ? "TIMEOUT" : "ERROR", reason },
      })
      return { handled: false }
    } finally {
      clearTimeout(timer)
    }

    // ----- Executor result card -------------------------------------------
    // Record what the agent service actually did (or wants us to do next).
    const resultLabel = (() => {
      switch (env.type) {
        case "OK":                    return "Direct tool call succeeded"
        case "ASK":                   return "Needs clarification"
        case "CONFIRMATION_REQUIRED": return `Awaiting confirm: ${env.tool || env.targetTool || "tool"}`
        case "FORBIDDEN":             return "Blocked — admin-only tool"
        case "GENERAL_CHAT":          return "General chat → falling back to KB"
        case "ERROR":                 return "Executor error → falling back to KB"
        default:                      return env.type || "unknown"
      }
    })()
    setStage(assistantId, "tool_invoke_result", {
      message: `Tool: ${resultLabel}`,
      payload: {
        result: env.type,
        tool: env.tool || env.targetTool || null,
        message: env.message || null,
        arguments: env.arguments || null,
        riskLevel: env.riskLevel || null,
      },
    })

    // GENERAL_CHAT / ERROR → don't render the envelope itself; let the
    // existing RAG flow take over so the user gets a real KB-grounded
    // answer instead of the canned hint. The Routing card above stays in
    // the timeline so they can still see what the classifier decided.
    if (env.type === "GENERAL_CHAT" || env.type === "ERROR") {
      return { handled: false }
    }

    // Render envelope into the assistant bubble.
    const lines = []
    if (env.type === "OK") {
      if (env.message) lines.push(env.message)
      if (env.result !== undefined) {
        lines.push("```json\n" + JSON.stringify(env.result, null, 2) + "\n```")
      }
    } else if (env.type === "ASK") {
      lines.push(env.clarificationQuestion || env.message || "Could you clarify?")
      if (Array.isArray(env.options) && env.options.length > 0) {
        const opts = env.options
          .map((o) => (typeof o === "string" ? `• ${o}` : `• ${o.label || JSON.stringify(o)}`))
          .join("\n")
        lines.push(opts)
      }
    } else if (env.type === "CONFIRMATION_REQUIRED") {
      const toolName = env.tool || env.targetTool || "tool"
      lines.push(
        env.message ||
          `I can run **${toolName}** with the following arguments. Reply **confirm** to proceed or **cancel** to abort.`
      )
      if (env.arguments) {
        lines.push("```json\n" + JSON.stringify(env.arguments, null, 2) + "\n```")
      }
      if (env.riskLevel) lines.push(`_Risk level: ${env.riskLevel}_`)
      pendingActionRef.current = {
        id: env.pendingActionId,
        tool: toolName,
        ts: Date.now(),
      }
    } else if (env.type === "FORBIDDEN") {
      lines.push(env.message || "You don't have permission to run that action.")
    } else {
      lines.push("```json\n" + JSON.stringify(env, null, 2) + "\n```")
    }

    const content = lines.filter(Boolean).join("\n\n")
    clearStage(assistantId)
    finalizeAssistant(assistantId, content || "[empty agent response]")
    return { handled: true }
  }

  const showTerm = (term, path) => {
    if (loading || uploading) return
    if (locatePageTerm(term, path)) onMinimize()
    else setErrorToast("This text is no longer on the page.")
  }

  const sendMessage = async (e) => {
    e?.preventDefault?.()
    touchSession()
    // Without a place the question stays in the box; the notice above it says where they stand.
    if (!(await holdsPlace())) return

    const typedText = input.trim()
    const visibleText = typedText || (
      composerFiles.some((file) => file.status === "ready")
        ? (
          typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("zh")
            ? "请分析我上传的文件。"
            : "Please analyze the uploaded file."
        )
        : ""
    )
    if ((!visibleText && composerFiles.length === 0) || loading) return

    const stillUploading = composerFiles.some((f) => f.status === "uploading")
    if (stillUploading) {
      setErrorToast("Wait for uploads to finish.")
      return
    }
    if (composerFiles.some(file => file.status === "error")) {
      setErrorToast("Remove the failed upload and add it again before sending.")
      return
    }
    const readyFiles = composerFiles
      .filter((f) => f.status === "ready" && f.attachmentId)
      .map((f) => ({
        id: f.attachmentId,
        name: f.name,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
      }))

    // --- Blog management auth guard ---
    if (visibleText && BLOG_MGMT_INTENT.test(visibleText)) {
      const { data: { session } } = await supabase.auth.getSession()
      const authedEmail = session?.user?.email
      if (!authedEmail || authedEmail.toLowerCase() !== BLOG_OWNER_EMAIL) {
        for (const file of composerFiles) void removeComposerFile(file.id)
        setMessages((prev) => [
          ...prev,
          { id: generateUUID(), role: "user", content: visibleText, attachments: [] },
          {
            id: generateUUID(),
            role: "assistant",
            content: "Blog management is restricted to the site owner. Please log in with the authorised account to continue.",
            showLoginCta: true,
          },
        ])
        setInput("")
        setComposerFiles([])
        setShowLoginDialog(true)
        return
      }
    }

    if (abortRef.current) {
      try {
        abortRef.current.abort()
      } catch {}
      abortRef.current = null
    }

    setLoading(true)
    setVoiceOpen(false)
    for (const file of composerFiles) pendingUploadsRef.current.delete(file.id)

    clearPageTarget()
    followAnswer.current = true
    setMessages((prev) => [...prev, { id: generateUUID(), role: "user", content: visibleText, attachments: readyFiles }])
    setInput("")
    setComposerFiles([])

    const assistantId = generateUUID()
    setFreshAnswerId(assistantId)
    const requestStartedAt = Date.now()
    const connectingStage = {
      id: `connecting-${assistantId}`,
      stage: "connecting",
      title: "Connecting to the assistant...",
      status: "started",
      ts: requestStartedAt,
    }
    setMessages((prev) => [...prev, {
      id: assistantId,
      role: "assistant",
      content: "",
      streaming: true,
      thinkingNow: connectingStage,
      executionStages: [connectingStage],
      toolCards: [],
    }])

    const baseQuestion = visibleText
    const requestMode = mode
    const attachmentRefs = readyFiles.map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
    }))
    
    // Capture page context at send time
    const pageCtx = extractPageContext(routerPathname || "/")

    const finalizeAndPersist = async () => {
      // Conversation persistence belongs to the authenticated agent backend.
      setLoading(false)
    }

    try {
      const { data: { session: activeSession } } = await supabase.auth.getSession()
      const ownerEmail = activeSession?.user?.email || null

      // ── Fast mode: try the agent (MCP tools) before RAG ─────────────────
      // - If the user is responding to a pending confirmation, preserve the
      //   raw utterance and let the backend LLM decide its meaning.
      // - Else pre-classify the utterance. If the agent owns it (OK / ASK /
      //   CONFIRMATION_REQUIRED / FORBIDDEN), render the envelope. Otherwise
      //   fall through to the existing Railway RAG SSE flow.
      if (requestMode === "regular") {
        if (pendingActionRef.current?.id) {
          const pendingId = pendingActionRef.current.id
          const historyForConfirm = messages
            .filter((m) => m.role === "user" || m.role === "assistant")
            .filter((m) => typeof m.content === "string" && m.content.trim() && !m.streaming)
            .slice(-6)
            .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 800) }))
          await startRagSSE({
            question: baseQuestion,
            attachments: [],
            assistantId,
            requestMode,
            currentSessionId: sessionId,
            onFinal: finalizeAndPersist,
            pageContext: pageCtx,
            userEmail: ownerEmail,
            conversationHistory: historyForConfirm,
            pendingActionId: pendingId,
          })
          return
        }

        // Explicit media requests use the public catalog. Preserve pending
        // confirmations, attachments and the existing agent path for other turns.
        const intent = !attachmentRefs.length && videoIntent(baseQuestion)
        if (intent && baseQuestion.length <= 300) {
          const controller = new AbortController()
          abortRef.current = controller
          const timer = setTimeout(() => controller.abort(), 7000)
          try {
            const res = await fetch("/api/videos", {signal: controller.signal})
            const data = res.ok ? await res.json() : null
            if (data?.videos && abortRef.current === controller && !controller.signal.aborted) {
              const picks = videoMatches(data.videos, baseQuestion).slice(0, 3).map(({video, matches}) => ({
                video, startMs: matches[0]?.startMs || 0, text: matches[0]?.text || video.summary,
              }))
              const zh = /[一-鿿]/.test(baseQuestion)
              const content = picks.length
                ? (zh ? "可以从这些时间点开始看。" : "Here are the matching videos and start times.")
                : (zh ? "没有找到匹配的片段。可以换个关键词，或浏览[视频库](/videos)。" : "No matching clip found. Try another keyword or browse the [video library](/videos).")
              setMessages(prev => prev.map(m => m.id !== assistantId ? m : {
                id: assistantId, role: "assistant", streaming: false, content, videoPicks: picks, playVideo: intent.play,
              }))
              abortRef.current = null
              setLoading(false)
              return
            }
          } catch { /* Fall through to the agent when the catalog is offline. */ }
          finally { clearTimeout(timer) }
          if (abortRef.current !== controller) return
          abortRef.current = null
        }

      }

      // Pass last 6 turns so RAG can resolve pronouns / follow-up questions.
      const historyForRag = messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .filter((m) => typeof m.content === "string" && m.content.trim() && !m.streaming && !m.errorCode)
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 800) }))
      await startRagSSE({ question: baseQuestion, attachments: attachmentRefs, assistantId, requestMode, currentSessionId: sessionId, onFinal: finalizeAndPersist, pageContext: pageCtx, userEmail: ownerEmail, conversationHistory: historyForRag })
    } catch (err) {
      if (err?.name === "AbortError") {
        // User stopped the stream — keep whatever partial content was buffered
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId && m.streaming ? { ...m, streaming: false, thinkingNow: null } : m,
          ),
        )
      } else {
        console.error("[ChatWidget] SSE failed:", err)
        logger.error("SSE failed:", err)
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? failAssistantMessage(m, err) : m,
          ),
        )
      }
      setLoading(false)
    } finally {
      for (const file of readyFiles) {
        deleteChatAttachment({ ragBase, sessionId, deviceId: chatDeviceId, attachmentId: file.id })
          .catch(() => logger.warn("Attachment deletion queued for server cleanup"))
      }
    }
  }

  const latestAssistantMessage = [...messages].reverse().find((message) => message.role === "assistant")
  // While the visitor is writing and no answer is in progress, he leans toward the message box.
  const answering = Boolean(latestAssistantMessage?.streaming)
  const headerPetState = voiceOpen || (!answering && input.trim()) ? "listening" : getMrPotState(latestAssistantMessage)
  const offeredGuide = Boolean(latestAssistantMessage && !answering && answerOffersGuide(latestAssistantMessage))
  const latestAnswerId = latestAssistantMessage?.id
  useEffect(() => {
    // An answer that ends by offering the guide gets a wink, once the little celebration is over.
    if (!offeredGuide) return undefined
    const timer = setTimeout(() => reactPot("wink"), 1500)
    return () => clearTimeout(timer)
  }, [offeredGuide, latestAnswerId, reactPot])
  const rateAnswer = async (id, verdict) => {
    // Keep writes ordered: cancelling cannot race a still-running save.
    if (pendingRatingsRef.current.has(id)) return
    pendingRatingsRef.current.add(id)
    setPendingRatings((prev) => ({ ...prev, [id]: true }))
    try {
      await sendAnswerFeedback({ runId: messages.find((message) => message.id === id)?.runId, verdict, sessionId })
      setMessages((prev) => prev.map((message) => (message.id === id ? { ...message, feedback: verdict } : message)))
      trackWidget("chat", verdict === "up" ? "answer_liked" : verdict === "down" ? "answer_disliked" : "answer_rating_cleared")
      reactPot(verdict === "up" ? "shy" : "none")
    } catch {
      setErrorToast(verdict === null ? "Your rating could not be removed. Please try again." : "Your rating could not be saved. Please try again.")
    } finally {
      pendingRatingsRef.current.delete(id)
      setPendingRatings((prev) => { const next = { ...prev }; delete next[id]; return next })
    }
  }

  return (
    <div
      className="bot-container relative mb-6 flex flex-col w-screen md:w-[440px] overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-gray-200 backdrop-blur dark:bg-gray-900 dark:ring-gray-700"
      aria-hidden={liveVoiceOpen || undefined}
      inert={liveVoiceOpen ? "" : undefined}
      onDragEnter={(event) => {
        if (!capabilities.attachments) return
        if (!isFileTransfer(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        fileDragDepthRef.current += 1
        if (!fileDragActive) reactPot("surprised")
        setFileDragActive(true)
      }}
      onDragOver={(event) => {
        if (!isFileTransfer(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = !capabilities.attachments || uploading || loading || composerFiles.length >= MAX_FILES_PER_MESSAGE ? "none" : "copy"
      }}
      onDragLeave={(event) => {
        if (!isFileTransfer(event.dataTransfer)) return
        event.stopPropagation()
        fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1)
        if (!fileDragDepthRef.current) setFileDragActive(false)
      }}
      onDrop={handleFileDrop}
      data-opening-workspace={workspaceOpen==="create"?"new-task":workspaceOpen===true?"workspace":undefined}
      style={{
        ...(desktopResizable
          ? {
            width: `${widgetSize.w}px`,
            height: `${widgetSize.h}px`,
            maxWidth: `min(${widgetSize.w}px, calc(100vw - 24px))`,
            maxHeight: "calc(var(--cw-viewport-height, 100vh) - 16px)",
          }
          : {}),
        ...(liveVoiceOpen ? { visibility: "hidden", opacity: 0, pointerEvents: "none" } : {}),
      }}
    >
      {fileDragActive && <div className="cw-file-drop" role="status" aria-live="polite">
        <Upload size={26} aria-hidden="true" />
        <strong>{loading ? "Response in progress" : uploading ? "Upload in progress" : composerFiles.length >= MAX_FILES_PER_MESSAGE ? "Attachment limit reached" : "Drop files"}</strong>
        <span>{loading ? "Add files once this answer has finished." : uploading ? "Add more once the current upload has finished."
          : composerFiles.length >= MAX_FILES_PER_MESSAGE ? `A message takes up to ${MAX_FILES_PER_MESSAGE} files.` : "PDF, image or text, up to 5 MB each"}</span>
      </div>}
      {desktopResizable ? (
        <>
          <div className="cw-resize-handle cw-resize-left" onMouseDown={(e) => startResize(e, "w")} />
          <div className="cw-resize-handle cw-resize-right" onMouseDown={(e) => startResize(e, "e")} />
          <div className="cw-resize-handle cw-resize-top" onMouseDown={(e) => startResize(e, "h")} />
          <div className="cw-resize-handle cw-resize-corner" onMouseDown={(e) => startResize(e, "both")} />
        </>
      ) : null}
      <header
        className="bot-header shrink-0 flex items-center justify-between border-b border-gray-200 px-2 py-2 dark:border-gray-700"
        onMouseDown={onDragStart}
      >
        <div className="cw-header-left">
          <div
            className="cw-brand"
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <MrPotAvatar state={headerPetState} size="header" announce reaction={potReaction} pulse={typingPulse} />
            {!AgentWorkspace && <span className="cw-brand-copy">
              <span className="cw-title">Mr Pot</span>
            </span>}
          </div>

          <div ref={modeWrapRef} className="cw-mode-wrap" onKeyDown={modeKeys}
            onMouseDown={e=>e.stopPropagation()}
            onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setModeOpen(false)}}>
            <button
              type="button"
              className={(AgentWorkspace ? "cw-identity " : "cw-mode-pill ") + (isThinking ? "deep" : "fast")}
              aria-label={AgentWorkspace ? "Chat mode: " + (isThinking ? "Deep" : "Fast") : undefined}
              title="Change chat mode"
              onClick={() => setModeOpen((v) => !v)}
              onTouchStart={(e) => e.stopPropagation()}
              aria-haspopup="menu"
              aria-expanded={modeOpen ? "true" : "false"}
            >
              {AgentWorkspace && <span className="cw-title">Mr Pot</span>}
              {isThinking ? <Brain className="cw-mode-ico" /> : <Zap className="cw-mode-ico" />}
              <span className="cw-mode-pill-label">{isThinking ? "Deep" : "Fast"}</span>
              <ChevronDown className={"cw-chev " + (modeOpen ? "open" : "")} />
            </button>

            {modeOpen ? (
              <div className="cw-mode-menu" role="menu" aria-label="Chat mode">
                <button
                  type="button"
                  className="cw-mode-item"
                  role="menuitemradio" aria-checked={!isThinking} tabIndex={-1}
                  onClick={() => {
                    setMode("regular")
                    closeModeMenu()
                  }}
                >
                  <span className="cw-mode-item-head">
                    <Zap className="cw-mode-item-ico" />
                    <span className="cw-mode-left">
                      <span className="cw-mode-name">Fast</span>
                      <span className="cw-mode-desc">Quick answers</span>
                    </span>
                  </span>
                  {mode === "regular" ? <Check className="cw-check" /> : null}
                </button>

                <button
                  type="button"
                  className="cw-mode-item"
                  role="menuitemradio" aria-checked={isThinking} tabIndex={-1}
                  onClick={() => {
                    if (!capabilities.deep) return
                    setMode("thinking")
                    closeModeMenu()
                  }}
                  disabled={!capabilities.deep}
                  title={!capabilities.deep ? DEEP_UNAVAILABLE : undefined}
                >
                  <span className="cw-mode-item-head">
                    <Brain className="cw-mode-item-ico" />
                      <span className="cw-mode-left">
                        <span className="cw-mode-name">Deep</span>
                        <span className="cw-mode-desc">{capabilities.deep ? "Research and verification" : "Temporarily unavailable"}</span>
                      </span>
                  </span>
                  {mode === "thinking" ? <Check className="cw-check" /> : null}
                </button>


              </div>
            ) : null}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {AgentWorkspace && <span className="cw-projects-wrap"><button className="cw-projects" type="button"
          aria-haspopup="dialog" title={taskHint||"Open workspace"} data-task={taskStatus}
          onMouseDown={e=>e.stopPropagation()} onTouchStart={e=>e.stopPropagation()}
          onClick={()=>{setModeOpen(false);setWorkspaceOpen(true)}} disabled={liveVoiceOpen}>
          <PanelsTopLeft size={17} aria-hidden="true"/><span>Workspace</span>
          {taskHint&&<i aria-hidden="true"/>}
        </button></span>}
        {liveVoiceEnabled && <button ref={liveVoiceTriggerRef} type="button" aria-label="Open live voice" title="Call Mr. Pot" aria-expanded={liveVoiceOpen}
          disabled={loading || uploading} onMouseDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}
          onClick={() => {
            if (liveVoiceAudioRef.current || liveVoiceOpen) return
            liveVoiceAudioRef.current = primeVoiceAudio()
            setVoiceOpen(false); setLiveVoiceOpen(true)
          }}
          style={{ display: "grid", placeItems: "center", width: 40, height: 40, padding: 0, border: "1px solid var(--cw-input-border)", borderRadius: 8, color: "var(--cw-input-text)", background: "var(--cw-input-bg)", transition: "background-color 150ms, color 150ms, border-color 150ms" }}>
          <Phone size={18} />
        </button>}
        <button
          type="button"
          aria-label="Minimize chat"
          className="shrink-button rounded-md p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
          onClick={onMinimize}
        >
          <Minus className="h-4 w-4" />
        </button>
        </div>
      </header>

      {AgentWorkspace && workspaceOpen && <WorkspaceBoundary onFailure={error=>{
        browserDiagnostics.report("workspace-render", error, workspaceOpen==="create"?"new-task":"workspace")
        setWorkspaceOpen(false)
        setTaskStatus(null)
        setErrorToast("Workspace couldn't open. Please try again.")
      }}>
        <AgentWorkspace visible={workspaceOpen!=="background"} createOnOpen={workspaceOpen==="create"}
          computerEntry={typeof workspaceOpen==="object"?workspaceOpen:undefined}
          deviceId={chatDeviceId} holdsPlace={holdsPlace}
          onTaskStatus={setTaskStatus} onClose={()=>setWorkspaceOpen("background")} />
      </WorkspaceBoundary>}
      {liveVoiceOpen && <LiveVoiceCall audioActivation={liveVoiceAudioRef.current} onClose={() => setLiveVoiceOpen(false)} />}

      {/* ✅ only this area scrolls */}
      <div ref={scrollRef} className="bot-messages flex-1 min-h-0 overflow-y-auto px-3 py-3">
        <div className="cw-transcript">
        {messages.map((m, index) => (
          <div key={m.id} className={m.role === "user" ? "cw-msg-row cw-user" : "cw-msg-row cw-bot"}
            data-fresh={freshAnswerId && m.id === freshAnswerId ? "true" : undefined}>
            <div
              className={m.role === "user" ? "user-message cw-bubble cw-bubble-user" :
                `bot-message cw-bubble cw-bubble-bot${m.streaming || wasRequested(m) ? " cw-turn" : ""}${m.streaming && !m.content ? " cw-preparing" : ""}`}
            >
              {m.role === "user" && Array.isArray(m.attachments) && m.attachments.length > 0 ? (
                <div className="cw-msg-files">
                  {m.attachments.map((f) => (
                    <AttachmentChip key={f.url || f.id || f.name} name={f.name} href={f.url} sizeBytes={f.sizeBytes} mimeType={f.mimeType} />
                  ))}
                </div>
              ) : null}

              {m.showLoginCta ? (
                <div className="cw-guide-message">
                  <p className="cw-guide-title">Login required</p>
                  <p className="cw-guide-copy">Blog management is restricted to the site owner.</p>
                  <div className="cw-guide-actions">
                    <button type="button" className="cw-guide-btn" onClick={() => setShowLoginDialog(true)}>
                      Log In
                      <ArrowUpRight className="cw-guide-ico" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : m.showGuideCta && !answerOffersGuide(m) ? (
                // The guide is this message: the welcome, or a reply that is only the offer.
                <>
                {m.content?.trim() && m.guideCopy?.trim() && m.content.trim() !== m.guideCopy.trim()
                  ? <MarkdownMessage key={`${m.id}-guide-answer`} content={m.content} /> : null}
                <div className="cw-guide-message">
                  <p className="cw-guide-title">{m.guideTitle || "Web guide"}</p>
                  <p className="cw-guide-copy">
                    {m.guideCopy || m.content || "Explore Yuqi's portfolio."}
                  </p>
                  <div className={"cw-guide-actions" + (AgentWorkspace && index===0 ? " cw-quick-actions" : "")}>
                    <button type="button" className="cw-guide-btn" onClick={() => triggerSiteTour(m, index)}>
                      {m.guideButtonLabel || "Start web guide"}
                      <ArrowUpRight className="cw-guide-ico" aria-hidden="true" />
                    </button>
                    {AgentWorkspace && index===0 && <button type="button" className="cw-new-task"
                      disabled={loading || uploading || liveVoiceOpen} onClick={() => setWorkspaceOpen("create")}>
                      <Plus size={16} aria-hidden="true" />New task
                    </button>}
                  </div>
                  {WorkspaceIntro && index===0 && <WorkspaceIntro />}
                </div>
                </>
              ) : m.role === "assistant" ? (
                m.streaming && !m.content ? (() => {
                  // Deep steps move into the run record once the answer arrives.
                  const research = researchRecord(m)
                  return (
                    <div className="cw-working">
                      <AnswerProgress stage={answerProgress(m, research)} since={m.executionStages?.[0]?.ts}
                        sourceCount={m.sourceCards?.filter(source => !source.sourceRequiresLogin).length} />
                      {research ? <ResearchSteps items={research.steps.length ? research.steps : research.plan} label={research.steps.length ? "Research steps" : "Plan"} /> : null}
                    </div>
                  )
                })() : (
                  <>
                    <MarkdownMessage content={m.content} streaming={Boolean(m.streaming)}
                      pageTerms={m.pagePath === window.location.pathname ? m.pageTerms : null}
                      onLocate={loading || uploading ? null : term => showTerm(term, m.pagePath)} />
                    {m.streaming && <span className="cw-stream-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
                  </>
                )
              ) : (
                renderTextWithLinks(m.content)
              )}

              {WorkspaceIntro && m.role==="assistant" && !m.streaming && !m.errorCode && m.content && wasRequested(m) &&
                messages[index-1]?.role==="user" &&
                <WorkspaceIntro question={messages[index-1].content} openComputer={path=>setWorkspaceOpen({path})} />}
              {m.role === "assistant" && !m.streaming && !m.errorCode && m.content && wasRequested(m) ? (
                <AnswerNavigation message={m} disabled={loading || uploading} onLocate={showTerm} onMinimize={onMinimize} />
              ) : null}

              {m.role === "assistant" && m.browserPlan && <BrowserActionPlan plan={m.browserPlan} active={freshBrowserPlansRef.current.has(m.id) && !m.streaming && !m.errorCode} />}

              {/* Sources, the execution record and the run ID share one line under the finished answer. */}
              {m.role === "assistant" && !m.streaming && !m.showLoginCta && wasRequested(m) ? (() => {
                const steps = runSteps(m, (stage, title) => getStageMeta(stage, title).label)
                return (
                  <AnswerFooter
                    question={messages[index - 1]?.role === "user" ? messages[index - 1].content : ""}
                    content={m.errorCode ? "" : m.content}
                    sources={mergeEvidence(m.sourceCards, m.relatedLinks)}
                    steps={steps}
                    totals={runTotals(m, steps)}
                    runId={m.runId}
                    guide={answerOffersGuide(m) ? { label: m.guideButtonLabel || "Start web guide", hint: m.guideCopy, onStart: () => triggerSiteTour(m, index) } : null}
                    research={researchRecord(m)}
                    feedback={m.feedback || null}
                    feedbackPending={Boolean(pendingRatings[m.id])}
                    onFeedback={m.errorCode || !m.id || !m.runId ? null : (verdict) => rateAnswer(m.id, verdict)}
                  />
                )
              })() : null}

              {m.videoPicks?.length > 0 && <VideoPicks picks={m.videoPicks} play={m.playVideo && m.id === latestAnswerId} />}
            </div>
          </div>
        ))}
        </div>
      </div>

      {errorToast && (
        <div className="cw-toast" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{errorToast}</span>
        </div>
      )}

      <ChatAdmissionNotice admission={admission} />
      <form
        onSubmit={sendMessage}
        className="input-area shrink-0 px-3 py-1"
        style={{
          backgroundColor: "var(--cw-input-bg)",
          borderTop: "1px solid var(--cw-input-border)",
          color: "var(--cw-input-text)",
        }}
      >
        {voiceOpen && <VoiceInput onClose={() => setVoiceOpen(false)} onInsert={text => {
          setInput(previous => previous.trimEnd() + (previous.trim() ? " " : "") + text)
          touchSession()
          requestAnimationFrame(() => textareaRef.current?.focus())
        }} />}
        {composerFiles.length > 0 ? (
          <div className="cw-tray">
            {composerFiles.map((f) => (
              <AttachmentChip key={f.id} name={f.name} status={f.status} progress={f.progress} sizeBytes={f.sizeBytes} mimeType={f.mimeType}
                onRemove={() => removeComposerFile(f.id)} />
            ))}
          </div>
        ) : null}

        <div
          style={{
            display: voiceOpen || liveVoiceOpen ? "none" : "flex",
            alignItems: "flex-end",
            gap: "12px",
            minHeight: "50px",
            width: "100%",
            border: "none",
            borderRadius: "0",
            backgroundColor: "transparent",
            padding: "0",
            boxSizing: "border-box",
          }}
        >
          {/* Upload button */}
          <button
            type="button"
            onClick={() => capabilities.attachments ? fileInputRef.current?.click() : setErrorToast(ATTACHMENTS_UNAVAILABLE)}
            disabled={loading || uploading || composerFiles.length >= MAX_FILES_PER_MESSAGE}
            aria-label={capabilities.attachments ? "Upload file" : "Image and PDF understanding temporarily unavailable"}
            aria-disabled={!capabilities.attachments || undefined}
            style={{
              width: "40px",
              height: "40px",
              minWidth: "40px",
              maxWidth: "40px",
              minHeight: "40px",
              maxHeight: "40px",
              flexShrink: 0,
              flexGrow: 0,
              borderRadius: "8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "#f97316",
              color: "white",
              border: "none",
              cursor: "pointer",
              opacity: !capabilities.attachments || loading || uploading || composerFiles.length >= MAX_FILES_PER_MESSAGE ? 0.6 : 1,
              padding: 0,
              boxSizing: "border-box",
            }}
            title={!capabilities.attachments ? ATTACHMENTS_UNAVAILABLE : composerFiles.length >= MAX_FILES_PER_MESSAGE ? `Max ${MAX_FILES_PER_MESSAGE} files` : "Upload"}
          >
            {uploading ? (
              <Loader2 size={18} className="cw-spin" aria-hidden="true" />
            ) : (
              <Plus size={22} />
            )}
          </button>

          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              // The first character makes him curious; every one after that is a nod.
              if (!input && e.target.value) reactPot("curious")
              setTypingPulse((count) => count + 1)
              setInput(e.target.value)
              touchSession()
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                if ((input.trim() || composerFiles.length > 0) && !loading) {
                  sendMessage()
                }
              }
            }}
            placeholder="Message Mr Pot"
            aria-label="Message input"
            rows={1}
            className="cw-textbox"
            style={{
              flex: "1 1 auto",
              minWidth: 0,
              width: "100%",
              minHeight: "40px",
              maxHeight: "72px",
              backgroundColor: "var(--cw-input-bg)",
              padding: "8px",
              fontSize: "16px",
              lineHeight: "24px",
              color: "var(--cw-input-text)",
              border: "1px solid var(--cw-input-border)",
              borderRadius: "10px",
              outline: "none",
              boxSizing: "border-box",
              resize: "none",
              overflowY: "auto",
              fontFamily: "inherit",
            }}
          />

          <button type="button" aria-label="Voice input" title="Dictate in any language. Audio is sent to the configured transcription provider; this site does not save recordings." aria-expanded={voiceOpen}
            disabled={loading} onClick={() => setVoiceOpen(value => !value)}
            style={{ display: "grid", placeItems: "center", flex: "0 0 36px", width: 36, height: 40, padding: 0, border: "1px solid var(--cw-input-border)", borderRadius: 8, color: "var(--cw-input-text)", background: "var(--cw-input-bg)" }}>
            <Mic size={18} />
          </button>
          {/* Stop / Send button */}
          {loading ? (
            <button
              type="button"
              aria-label="Stop generating"
              onClick={() => {
                // 1. Abort whichever phase's controller is in-flight
                //    (router / agent / contact / RAG-SSE all register here).
                if (abortRef.current) {
                  try { abortRef.current.abort() } catch {}
                  abortRef.current = null
                }
                // 2. Synchronous UI cleanup — never wait on the async catch
                //    path, which may not fire for every phase. The user
                //    expects the bubble to stop, the input to come back,
                //    and the spinner to go away immediately.
                setLoading(false)
                setMessages((prev) =>
                  prev.map((m) => {
                    if (!m.streaming) return m
                    stoppedAssistantIdsRef.current.add(m.id)
                    const now = Date.now()
                    const existingTools = Array.isArray(m.toolCards) ? m.toolCards : []
                    const existingStages = Array.isArray(m.executionStages) ? m.executionStages : []
                    const closedCards = existingTools.map((c) =>
                      c.tsEnd ? c : { ...c, tsEnd: now },
                    )
                    const closedStages = existingStages.map((stage) =>
                      stage.tsEnd ? stage : { ...stage, tsEnd: now },
                    )
                    const trimmed = typeof m.content === "string" ? m.content.trim() : ""
                    return {
                      ...m,
                      streaming: false,
                      thinkingNow: null,
                      toolCards: closedCards,
                      executionStages: closedStages,
                      content: trimmed ? m.content : "_Stopped._",
                      isHtml: trimmed ? m.isHtml : false,
                    }
                  }),
                )
              }}
              style={{
                width: "40px",
                height: "40px",
                minWidth: "40px",
                maxWidth: "40px",
                minHeight: "40px",
                maxHeight: "40px",
                flexShrink: 0,
                flexGrow: 0,
                borderRadius: "8px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "#ef4444",
                color: "white",
                border: "none",
                cursor: "pointer",
                padding: 0,
                boxSizing: "border-box",
              }}
            >
              <Square style={{ width: "16px", height: "16px", color: "white", fill: "white" }} />
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Send message"
              disabled={!input.trim() && composerFiles.length === 0}
              style={{
                width: "40px",
                height: "40px",
                minWidth: "40px",
                maxWidth: "40px",
                minHeight: "40px",
                maxHeight: "40px",
                flexShrink: 0,
                flexGrow: 0,
                borderRadius: "8px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "#f97316",
                color: "white",
                border: "none",
                cursor: "pointer",
                opacity: !input.trim() && composerFiles.length === 0 ? 0.5 : 1,
                padding: 0,
                boxSizing: "border-box",
              }}
            >
              <ArrowUp style={{ width: "18px", height: "18px", color: "white" }} strokeWidth={2.4} />
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPTED_UPLOAD_EXTENSIONS}
            onChange={(e) => {
              touchSession()
              pickFiles(e.target.files)
              e.target.value = ""
            }}
            hidden
          />
        </div>
      </form>

      <style jsx global>{`
        #__chat_widget_root button::before,
        #__chat_widget_root button::after {
          content: none !important;
          display: none !important;
        }
        /* ===== AG-UI Chat Agent Styles ===== */
        #__chat_widget_root .bot-container {
          height: min(62vh, 500px);
          max-height: min(500px, calc(var(--cw-viewport-height, 100vh) - 16px));
          background: linear-gradient(145deg, #ffffff 0%, #f8fafc 60%, #f1f5f9 100%) !important;
          position: relative;
          border: 1px solid rgba(99, 102, 241, 0.18) !important;
          box-shadow: 
            0 0 0 1px rgba(99, 102, 241, 0.08),
            0 20px 50px -12px rgba(0, 0, 0, 0.1),
            0 0 60px -20px rgba(99, 102, 241, 0.15),
            inset 0 1px 0 rgba(255, 255, 255, 0.9) !important;
        }
        
        #__chat_widget_root .bot-container::before {
          content: '';
          position: absolute;
          inset: 0;
          background: 
            radial-gradient(ellipse at top, rgba(99, 102, 241, 0.06) 0%, transparent 50%),
            radial-gradient(ellipse at bottom, rgba(139, 92, 246, 0.04) 0%, transparent 50%);
          pointer-events: none;
          border-radius: inherit;
        }
        
        #__chat_widget_root .bot-container::after {
          content: '';
          position: absolute;
          top: -1px;
          left: 20%;
          right: 20%;
          height: 1px;
          background: linear-gradient(90deg, transparent, rgba(99, 102, 241, 0.5), transparent);
          pointer-events: none;
        }



        /* ===== MathJax / Markdown tuning ===== */
        #__chat_widget_root .cw-md {
          line-height: 1.55;
          min-width: 0;
          max-width: 100%;
        }
        #__chat_widget_root .cw-md mjx-container {
          max-width: 100%;
          overflow-x: auto;
          overflow-y: hidden;
          padding: 0.15em 0;
        }
        #__chat_widget_root .cw-md mjx-container[display="true"] {
          display: block;
          margin: 0.65em 0;
          overscroll-behavior-x: contain;
        }
        #__chat_widget_root .cw-md mjx-container svg {
          max-width: none;
        }
        #__chat_widget_root .cw-md p {
          margin: 0.55em 0;
        }
        #__chat_widget_root .cw-md p:first-child {
          margin-top: 0;
        }
        #__chat_widget_root .cw-md p:last-child {
          margin-bottom: 0;
        }
        #__chat_widget_root .cw-md p.cw-math-only {
          margin: 0.25em 0;
        }
        
        /* Headings */
        #__chat_widget_root .cw-md h1,
        #__chat_widget_root .cw-md h2,
        #__chat_widget_root .cw-md h3,
        #__chat_widget_root .cw-md h4,
        #__chat_widget_root .cw-md h5,
        #__chat_widget_root .cw-md h6 {
          margin: 0.8em 0 0.4em 0;
          font-weight: 600;
          line-height: 1.3;
        }
        #__chat_widget_root .cw-md h1:first-child,
        #__chat_widget_root .cw-md h2:first-child,
        #__chat_widget_root .cw-md h3:first-child {
          margin-top: 0;
        }
        #__chat_widget_root .cw-md h1 { font-size: 1.3em; }
        #__chat_widget_root .cw-md h2 { font-size: 1.2em; }
        #__chat_widget_root .cw-md h3 { font-size: 1.1em; }
        #__chat_widget_root .cw-md h4 { font-size: 1em; }
        #__chat_widget_root .cw-md h5 { font-size: 0.95em; }
        #__chat_widget_root .cw-md h6 { font-size: 0.9em; }
        
        /* Lists */
        #__chat_widget_root .cw-md ul,
        #__chat_widget_root .cw-md ol {
          margin: 0.5em 0;
          padding-left: 1.5em;
        }
        #__chat_widget_root .cw-md li {
          margin: 0.25em 0;
        }
        #__chat_widget_root .cw-md li > ul,
        #__chat_widget_root .cw-md li > ol {
          margin: 0.2em 0;
        }
        #__chat_widget_root .cw-md ul {
          list-style-type: disc;
        }
        #__chat_widget_root .cw-md ol {
          list-style-type: decimal;
        }
        #__chat_widget_root .cw-md li::marker {
          color: #6b7280;
        }
        :global(body.dark-skin) #__chat_widget_root .cw-md li::marker,
        :global(.dark) #__chat_widget_root .cw-md li::marker {
          color: #9ca3af;
        }

        /* Inline styles */
        #__chat_widget_root .cw-md strong {
          font-weight: 600;
        }
        #__chat_widget_root .cw-md em {
          font-style: italic;
        }
        
        /* Blockquote */
        #__chat_widget_root .cw-md blockquote {
          margin: 0.5em 0;
          padding: 0.3em 0.8em;
          border-left: 3px solid #d1d5db;
          background: rgba(0, 0, 0, 0.03);
          color: #4b5563;
        }
        :global(body.dark-skin) #__chat_widget_root .cw-md blockquote,
        :global(.dark) #__chat_widget_root .cw-md blockquote {
          border-left-color: #4b5563;
          background: rgba(255, 255, 255, 0.05);
          color: #d1d5db;
        }
        
        /* Horizontal rule */
        #__chat_widget_root .cw-md hr {
          margin: 0.8em 0;
          border: none;
          border-top: 1px solid #e5e7eb;
        }
        :global(body.dark-skin) #__chat_widget_root .cw-md hr,
        :global(.dark) #__chat_widget_root .cw-md hr {
          border-top-color: #374151;
        }
        
        /* Tables */
        #__chat_widget_root .cw-md table {
          border-collapse: collapse;
          margin: 0.5em 0;
          font-size: 0.9em;
          width: 100%;
        }
        #__chat_widget_root .cw-md th,
        #__chat_widget_root .cw-md td {
          border: 1px solid #d1d5db;
          padding: 0.4em 0.6em;
          text-align: left;
        }
        #__chat_widget_root .cw-md th {
          background: rgba(0, 0, 0, 0.04);
          font-weight: 600;
        }
        :global(body.dark-skin) #__chat_widget_root .cw-md th,
        :global(.dark) #__chat_widget_root .cw-md th {
          background: rgba(255, 255, 255, 0.06);
          border-color: #4b5563;
        }
        :global(body.dark-skin) #__chat_widget_root .cw-md td,
        :global(.dark) #__chat_widget_root .cw-md td {
          border-color: #4b5563;
        }
        
        #__chat_widget_root .cw-md mjx-container {
          max-width: 100%;
          overflow-x: auto;
          overflow-y: hidden;
          -webkit-overflow-scrolling: touch;
        }
        #__chat_widget_root .cw-md mjx-container[display="true"] {
          display: block;
          margin: 0.25em 0 !important;
        }
        #__chat_widget_root .cw-md mjx-container::-webkit-scrollbar {
          height: 6px;
        }
        #__chat_widget_root .cw-md mjx-container::-webkit-scrollbar-thumb {
          background: rgba(148, 163, 184, 0.55);
          border-radius: 999px;
        }

        /* ===== Desktop resize handles (show on hover only) ===== */
        #__chat_widget_root .cw-resize-handle {
          position: absolute;
          z-index: 60;
          opacity: 0;
          pointer-events: none;
          transition: opacity 120ms ease;
        }

        #__chat_widget_root .bot-container:hover .cw-resize-handle {
          opacity: 1;
          pointer-events: auto;
        }

        #__chat_widget_root .cw-resize-left {
          left: -6px;
          top: 14px;
          bottom: 14px;
          width: 12px;
          cursor: ew-resize;
        }

        #__chat_widget_root .cw-resize-right {
          right: -6px;
          top: 14px;
          bottom: 14px;
          width: 12px;
          cursor: ew-resize;
        }

        #__chat_widget_root .cw-resize-top {
          top: -6px;
          left: 14px;
          right: 14px;
          height: 12px;
          cursor: ns-resize;
        }

        #__chat_widget_root .cw-resize-corner {
          top: -6px;
          left: -6px;
          width: 14px;
          height: 14px;
          cursor: nwse-resize;
        }

        @media (max-width: 767px), (hover: none), (pointer: coarse) {
          #__chat_widget_root .cw-resize-handle {
            display: none !important;
          }
        }

        :global(body.dark-skin) #__chat_widget_root .bot-container,
        :global(.dark) #__chat_widget_root .bot-container {
          background: linear-gradient(145deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%) !important;
          border-color: rgba(99, 102, 241, 0.3) !important;
          box-shadow: 
            0 0 0 1px rgba(99, 102, 241, 0.1),
            0 25px 60px -12px rgba(0, 0, 0, 0.5),
            0 0 80px -20px rgba(99, 102, 241, 0.4),
            inset 0 1px 0 rgba(255, 255, 255, 0.05) !important;
          color: #e5e7eb;
        }
        
        :global(body.dark-skin) #__chat_widget_root .bot-container::before,
        :global(.dark) #__chat_widget_root .bot-container::before {
          background: 
            radial-gradient(ellipse at top, rgba(99, 102, 241, 0.15) 0%, transparent 50%),
            radial-gradient(ellipse at bottom right, rgba(139, 92, 246, 0.1) 0%, transparent 50%);
        }

        /* AG-UI Header */
        #__chat_widget_root .bot-header {
          background: rgba(248, 250, 252, 0.97) !important;
          backdrop-filter: blur(16px) !important;
          border-bottom: 1px solid rgba(99, 102, 241, 0.15) !important;
          color: #1e293b !important;
          position: relative;
          z-index: 10;
        }
        
        #__chat_widget_root .bot-header::after {
          content: '';
          position: absolute;
          bottom: 0;
          left: 10%;
          right: 10%;
          height: 1px;
          background: linear-gradient(90deg, transparent, rgba(99, 102, 241, 0.4), transparent);
        }
        
        :global(body.dark-skin) #__chat_widget_root .bot-header,
        :global(.dark) #__chat_widget_root .bot-header {
          background: rgba(15, 23, 42, 0.97) !important;
          backdrop-filter: blur(16px);
          border-color: rgba(99, 102, 241, 0.2) !important;
          color: #e5e7eb !important;
        }

        /* AG-UI Messages Area */
        #__chat_widget_root .bot-messages {
          background: transparent !important;
          position: relative;
        }
        
        /* AG-UI Scrollbar */
        #__chat_widget_root .bot-messages::-webkit-scrollbar {
          width: 6px;
        }
        
        #__chat_widget_root .bot-messages::-webkit-scrollbar-track {
          background: transparent;
        }
        
        #__chat_widget_root .bot-messages::-webkit-scrollbar-thumb {
          background: rgba(99, 102, 241, 0.3);
          border-radius: 999px;
        }
        
        #__chat_widget_root .bot-messages::-webkit-scrollbar-thumb:hover {
          background: rgba(99, 102, 241, 0.5);
        }
        
        :global(body.dark-skin) #__chat_widget_root .bot-messages,
        :global(.dark) #__chat_widget_root .bot-messages {
          background: transparent !important;
        }
        
        /* AG-UI Input Area */
        #__chat_widget_root .input-area {
          background: rgba(248, 250, 252, 0.97) !important;
          backdrop-filter: blur(16px) !important;
          border-top: 1px solid rgba(99, 102, 241, 0.15) !important;
          position: relative;
        }
        
        #__chat_widget_root .input-area::before {
          content: '';
          position: absolute;
          top: 0;
          left: 10%;
          right: 10%;
          height: 1px;
          background: linear-gradient(90deg, transparent, rgba(99, 102, 241, 0.3), transparent);
        }

        :global(body.dark-skin) #__chat_widget_root .input-area,
        :global(.dark) #__chat_widget_root .input-area {
          background: rgba(15, 23, 42, 0.9) !important;
          border-top-color: rgba(99, 102, 241, 0.2) !important;
        }

        :global(body.dark-skin) #__chat_widget_root,
        :global(.dark) #__chat_widget_root {
          background: transparent !important;
        }

        /* === Force the input bar to stay at the bottom === */
        #__chat_widget_root .bot-container {
          display: flex !important;
          flex-direction: column !important;
        }

        #__chat_widget_root .bot-header {
          flex: 0 0 auto !important;
        }

        #__chat_widget_root .bot-messages {
          flex: 1 1 auto !important;
          min-height: 0 !important; /* critical for scroll area in flex layouts */
          overflow-y: auto !important;
        }

        #__chat_widget_root .input-area {
          flex: 0 0 auto !important;
          margin-top: auto !important; /* push input area to the bottom */
        }

        @supports (height: 100dvh) {
          #__chat_widget_root .bot-container {
            height: min(62dvh, 500px);
          }
        }

        #__chat_widget_root .bot-messages {
          min-height: 0;
          overflow-y: auto;
        }

        .bot-message,
        .user-message {
          overflow-wrap: anywhere;
          word-break: break-word;
          white-space: pre-wrap;
        }

        /* ===== Bubble scaling (CSS-only; follows ChatWidget width) ===== */
        #__chat_widget_root {
          --cw-bubble-max: 82%;
        }

        #__chat_widget_root .bot-messages {
          width: 100%;
        }

        #__chat_widget_root .cw-msg-row {
          display: flex;
          width: 100%;
        }
        #__chat_widget_root .cw-msg-row.cw-user {
          justify-content: flex-end;
        }
        #__chat_widget_root .cw-msg-row.cw-bot {
          justify-content: flex-start;
          align-items: flex-start;
        }

        #__chat_widget_root .cw-bubble {
          box-sizing: border-box;
          /*
            Bubble should align to the side and grow/shrink with ChatWidget width.
            Use max-width as a percentage (scales with widget), but let width shrink-to-content
            to avoid huge empty space for short user messages.
          */
          max-width: var(--cw-bubble-max);
          width: auto;
          display: inline-block;
          flex: 0 1 auto;
          min-width: 0;
        }

        /* AG-UI User Bubble */
        #__chat_widget_root .cw-bubble-user {
          background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
          border: 1px solid rgba(139, 92, 246, 0.4);
          color: #ffffff;
          padding: 12px 18px;
          font-size: 14px;
          line-height: 1.55;
          border-radius: 20px 20px 6px 20px;
          box-shadow: 
            0 4px 16px rgba(99, 102, 241, 0.3),
            inset 0 1px 0 rgba(255, 255, 255, 0.15);
          position: relative;
        }
        
        #__chat_widget_root .cw-bubble-user::before {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          background: linear-gradient(180deg, rgba(255,255,255,0.1) 0%, transparent 50%);
          pointer-events: none;
        }

        /* AG-UI Bot/Agent Bubble */
        #__chat_widget_root .cw-bubble-bot {
          background: rgba(248, 250, 252, 0.94);
          backdrop-filter: blur(16px);
          border: 1px solid rgba(100, 116, 139, 0.18);
          color: #1e293b;
          padding: 10px 14px 14px;
          font-size: 14px;
          line-height: 1.68;
          border-radius: 8px;
          box-shadow: 
            0 10px 28px rgba(15, 23, 42, 0.08),
            inset 0 1px 0 rgba(255, 255, 255, 0.8);
          position: relative;
          width: min(100%, 760px);
          max-width: 92%;
        }
        
        #__chat_widget_root .cw-bubble-bot::before {
          content: none;
          position: absolute;
          left: -8px;
          top: 12px;
          width: 4px;
          height: 4px;
          background: linear-gradient(135deg, #6366f1, #8b5cf6);
          border-radius: 50%;
          box-shadow: 0 0 8px rgba(99, 102, 241, 0.6);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-bubble-bot,
        :global(.dark) #__chat_widget_root .cw-bubble-bot {
          background: rgba(22, 32, 52, 0.92);
          backdrop-filter: blur(16px);
          border-color: rgba(148, 163, 184, 0.18);
          color: #e2e8f0;
          box-shadow: 
            0 14px 34px rgba(0, 0, 0, 0.26),
            inset 0 1px 0 rgba(255, 255, 255, 0.05);
        }

        .bot-message a.chat-link {
          text-decoration: underline;
          text-underline-offset: 2px;
        }

        .bot-message a.chat-link:hover {
          opacity: 0.85;
        }

        .bot-message img,
        .bot-message video {
          max-width: 100% !important;
          height: auto !important;
        }

        .bot-message table {
          width: 100% !important;
          max-width: 100% !important;
          display: block !important;
          overflow-x: auto !important;
          border-collapse: collapse !important;
        }

        .cw-guide-message {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .cw-guide-title {
          margin: 0;
          font-weight: 700;
          font-size: 14px;
          color: inherit;
        }

        .cw-guide-copy {
          margin: 0;
          font-size: 13px;
          line-height: 1.4;
          color: var(--cw-input-placeholder);
        }

        .cw-guide-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
        }

        #__chat_widget_root .cw-guide-btn {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 10px 14px;
          border-radius: 12px;
          background: linear-gradient(135deg, #2563eb, #22d3ee);
          color: #f8fafc;
          font-weight: 700;
          font-size: 13px;
          letter-spacing: 0.01em;
          border: none;
          cursor: pointer;
          box-shadow: 0 10px 20px rgba(37, 99, 235, 0.25);
          transition: transform 160ms ease, box-shadow 160ms ease, filter 160ms ease;
        }

        #__chat_widget_root .cw-guide-btn:hover {
          transform: translateY(-1px);
          box-shadow: 0 12px 22px rgba(34, 211, 238, 0.32);
          filter: brightness(1.02);
        }

        #__chat_widget_root .cw-guide-btn:active {
          transform: translateY(0);
          box-shadow: 0 8px 16px rgba(37, 99, 235, 0.2);
        }

        #__chat_widget_root .cw-guide-btn:focus-visible {
          outline: none;
          box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.35), 0 10px 20px rgba(34, 211, 238, 0.3);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-guide-btn {
          background: linear-gradient(135deg, #38bdf8, #7c3aed);
          color: #0b1224;
          box-shadow: 0 10px 20px rgba(124, 58, 237, 0.25);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-guide-btn:hover {
          box-shadow: 0 12px 22px rgba(56, 189, 248, 0.3);
        }

        .cw-guide-ico {
          width: 16px;
          height: 16px;
        }

        /* ===== AG-UI Theme tokens ===== */
        :global(body) #__chat_widget_root {
          --cw-input-bg: rgba(248, 250, 252, 0.95);
          --cw-input-border: rgba(99, 102, 241, 0.2);
          --cw-input-border-strong: rgba(99, 102, 241, 0.4);
          --cw-input-text: #1e293b;
          --cw-input-placeholder: #94a3b8;
          --cw-attachment-border: rgba(99, 102, 241, 0.2);
          --cw-attachment-border-strong: rgba(99, 102, 241, 0.4);
          --cw-attachment-bg: rgba(241, 245, 249, 0.8);
          --cw-progress-surface: rgba(241, 245, 249, 0.9);
          --cw-progress-track: rgba(226, 232, 240, 0.8);
          --ag-accent: #6366f1;
          --ag-accent-glow: rgba(99, 102, 241, 0.3);
        }

        :global(body.dark-skin) #__chat_widget_root,
        :global(.dark) #__chat_widget_root {
          --cw-input-bg: rgba(30, 41, 59, 0.9);
          --cw-input-border: rgba(99, 102, 241, 0.3);
          --cw-input-border-strong: rgba(99, 102, 241, 0.5);
          --cw-input-text: #e2e8f0;
          --cw-input-placeholder: #94a3b8;
          --cw-attachment-border: rgba(99, 102, 241, 0.3);
          --cw-attachment-border-strong: rgba(99, 102, 241, 0.5);
          --cw-attachment-bg: rgba(30, 41, 59, 0.8);
          --cw-progress-surface: rgba(30, 41, 59, 0.9);
          --cw-progress-track: rgba(55, 65, 81, 0.8);
          --ag-accent: #818cf8;
          --ag-accent-glow: rgba(129, 140, 248, 0.5);
        }
        
        /* AG-UI Textbox styles */
        #__chat_widget_root .cw-textbox {
          background: var(--cw-input-bg) !important;
          border: 1px solid var(--cw-input-border) !important;
          color: var(--cw-input-text) !important;
          border-radius: 12px !important;
          transition: border-color 200ms ease, box-shadow 200ms ease !important;
        }
        
        #__chat_widget_root .cw-textbox:focus {
          border-color: var(--ag-accent) !important;
          box-shadow: 0 0 0 3px var(--ag-accent-glow), 0 0 20px -5px var(--ag-accent-glow) !important;
          outline: none !important;
        }
        
        /* AG-UI Send button */
        #__chat_widget_root .cw-send-btn,
        #__chat_widget_root button[type="submit"] {
          background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%) !important;
          border: none !important;
          color: white !important;
          box-shadow: 0 4px 12px rgba(99, 102, 241, 0.3) !important;
          transition: transform 150ms ease, box-shadow 150ms ease !important;
        }
        
        #__chat_widget_root .cw-send-btn:hover,
        #__chat_widget_root button[type="submit"]:hover {
          transform: translateY(-1px) !important;
          box-shadow: 0 6px 20px rgba(99, 102, 241, 0.4) !important;
        }
        
        /* AG-UI Loading/thinking animation */
        @keyframes ag-pulse {
          0%, 100% { opacity: 0.4; transform: scale(1); }
          50% { opacity: 1; transform: scale(1.05); }
        }
        
        @keyframes ag-glow {
          0%, 100% { box-shadow: 0 0 5px var(--ag-accent-glow); }
          50% { box-shadow: 0 0 20px var(--ag-accent-glow), 0 0 40px var(--ag-accent-glow); }
        }
        
        #__chat_widget_root .cw-thinking-dot {
          animation: ag-pulse 1.4s ease-in-out infinite;
        }
        
        #__chat_widget_root .cw-thinking-dot:nth-child(2) {
          animation-delay: 0.2s;
        }
        
        #__chat_widget_root .cw-thinking-dot:nth-child(3) {
          animation-delay: 0.4s;
        }

        #__chat_widget_root .input-area textarea::placeholder {
          color: var(--cw-input-placeholder);
        }

        @keyframes toastIn {
          from {
            opacity: 0;
            transform: translateY(-10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        /* ===== Mode drawer ===== */
        #__chat_widget_root .cw-mode-wrap {
          position: relative;
        }

        #__chat_widget_root .cw-mode-btn {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 8px;
          border-radius: 10px;
          border: 1px solid transparent;
          background: transparent;
          cursor: pointer;
          color: inherit;
        }

        #__chat_widget_root .cw-mode-btn:hover {
          background: rgba(243, 244, 246, 0.9);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-btn:hover {
          background: rgba(31, 41, 55, 0.8);
        }

        #__chat_widget_root .cw-header-left {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }

        #__chat_widget_root .cw-brand {
          display: inline-flex;
          align-items: center;
          gap: 9px;
          min-width: 0;
        }

        #__chat_widget_root .cw-brand-copy {
          display: flex;
          flex-direction: column;
          gap: 1px;
          min-width: 0;
        }

        @keyframes cw-status-pulse {
          0%, 100% { opacity: 0.5; transform: scale(0.86); }
          50% { opacity: 1; transform: scale(1.08); }
        }

        /* The name and mode form one touch target. */
        #__chat_widget_root .cw-identity {
          all: unset;
          box-sizing: border-box;
          cursor: pointer;
          display: grid;
          grid-template-columns: 14px auto 14px;
          align-items: center;
          gap: 3px 4px;
          min-height: 46px;
          padding: 4px 7px;
          margin-left: -7px;
          color: var(--cwm-muted);
          font: 500 12.5px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          letter-spacing: 0;
          text-transform: none;
          border-radius: 8px;
          white-space: nowrap;
        }
        #__chat_widget_root .cw-identity .cw-title { grid-column: 1 / -1; }
        #__chat_widget_root .cw-identity svg { color: inherit; width: 14px; height: 14px; margin: 0; filter: none; }
        #__chat_widget_root .cw-identity.deep .cw-mode-ico { color: var(--cwm-accent); }
        #__chat_widget_root .cw-identity:is(:hover,[aria-expanded=true]) { background: var(--cwm-fill); color: var(--cwm-ink); }
        #__chat_widget_root#__chat_widget_root .cw-identity + .cw-mode-menu {
          left: -42px !important;
          transform: none;
          top: calc(100% + 4px);
          width: min(236px, calc(100vw - 62px));
          padding: 5px;
          border-radius: 12px !important;
        }
        #__chat_widget_root .cw-identity + .cw-mode-menu .cw-mode-item {
          border-radius: 8px;
          padding: 11px 10px;
          align-items: center;
          font-family: inherit;
          color: var(--cwm-soft);
          text-transform: none;
          letter-spacing: 0;
        }
        #__chat_widget_root .cw-identity + .cw-mode-menu .cw-mode-item:is(:hover,:focus-visible,[aria-checked=true]) {
          background: var(--cwm-fill);
        }
        #__chat_widget_root .cw-identity + .cw-mode-menu .cw-mode-desc { font-weight: 400; }
        #__chat_widget_root .cw-identity + .cw-mode-menu .cw-check { color: var(--cwm-match-edge); }
        #__chat_widget_root .cw-projects-wrap { display: flex; margin-right: 5px; }
        #__chat_widget_root .cw-projects-wrap .cw-projects,
        #__chat_widget_root .cw-quick-actions .cw-new-task {
          all: unset;
          box-sizing: border-box;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 7px;
          height: 40px;
          padding: 0 12px;
          border-radius: 10px;
          color: var(--cwm-match-ink);
          background: var(--cwm-match-fill);
          font: 600 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          text-transform: none;
          letter-spacing: 0;
          position: relative;
          white-space: nowrap;
          transition: background-color 150ms ease;
        }
        #__chat_widget_root .cw-projects-wrap .cw-projects:hover { background: var(--cwm-match-hover); }
        #__chat_widget_root .cw-projects i {
          position: absolute;
          top: 1px;
          right: 1px;
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #168963;
          box-shadow: 0 0 0 2px var(--cwm-surface);
        }
        #__chat_widget_root .cw-projects[data-task="paused"] i,
        #__chat_widget_root .cw-projects[data-task="manual"] i { background: var(--cwm-accent); }
        #__chat_widget_root .cw-quick-actions { display: flex; gap: 8px; flex-wrap: wrap; }
        #__chat_widget_root#__chat_widget_root .cw-quick-actions .cw-guide-btn,
        #__chat_widget_root .cw-quick-actions .cw-new-task {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 13px !important;
          height: 40px !important;
          padding: 0 12px !important;
          border-radius: 20px !important;
          gap: 5px;
        }
        #__chat_widget_root .cw-quick-actions .cw-new-task { color: var(--cwm-ink); background: var(--cwm-fill); }
        #__chat_widget_root .cw-quick-actions .cw-new-task:hover { background: var(--cwm-fill-strong); }
        #__chat_widget_root :is(.cw-identity,.cw-projects,.cw-new-task,.cw-mode-item):focus-visible {
          outline: 2px solid var(--cwm-match-edge);
          outline-offset: 1px;
        }
        @media (max-width: 360px) {
          #__chat_widget_root .cw-projects-wrap { margin-right: 0; }
          #__chat_widget_root .cw-projects-wrap .cw-projects { padding: 0 9px; gap: 5px; }
          #__chat_widget_root#__chat_widget_root .cw-quick-actions .cw-guide-btn,
          #__chat_widget_root .cw-quick-actions .cw-new-task { padding: 0 9px !important; }
        }
        @media (max-width: 350px) {
          #__chat_widget_root .cw-projects-wrap .cw-projects svg { display: none; }
          #__chat_widget_root .cw-identity { padding-inline: 4px; margin-left: -4px; }
        }
        /* AG-UI Mode Pills */
        #__chat_widget_root .cw-mode-pill {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 6px 10px;
          border-radius: 10px;
          border: 1px solid rgba(99, 102, 241, 0.2);
          background: rgba(99, 102, 241, 0.1);
          cursor: pointer;
          color: #374151;
          font-size: 13px;
          font-weight: 600;
          line-height: 1;
          transition: all 200ms ease;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill,
        :global(.dark) #__chat_widget_root .cw-mode-pill {
          color: #e2e8f0;
        }

        #__chat_widget_root .cw-mode-pill:focus-visible {
          outline: none;
          box-shadow: 0 0 0 2px var(--ag-accent-glow);
        }

        #__chat_widget_root .cw-mode-ico {
          width: 16px;
          height: 16px;
          flex: 0 0 auto;
          opacity: 0.95;
        }

        /* Fast mode - AG-UI style */
        #__chat_widget_root .cw-mode-pill.fast {
          background: rgba(99, 102, 241, 0.1);
          border-color: rgba(99, 102, 241, 0.2);
          color: #4338ca;
        }

        #__chat_widget_root .cw-mode-pill.fast:hover {
          background: rgba(99, 102, 241, 0.18);
          border-color: rgba(99, 102, 241, 0.35);
          box-shadow: 0 0 12px rgba(99, 102, 241, 0.15);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill.fast {
          background: rgba(99, 102, 241, 0.15);
          border-color: rgba(99, 102, 241, 0.25);
          color: #c7d2fe;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill.fast:hover {
          background: rgba(99, 102, 241, 0.25);
          border-color: rgba(99, 102, 241, 0.4);
        }

        /* Deep mode - AG-UI amber accent */
        #__chat_widget_root .cw-mode-pill.deep {
          border-radius: 999px;
          background: linear-gradient(135deg, rgba(245, 158, 11, 0.15) 0%, rgba(217, 119, 6, 0.1) 100%);
          border-color: rgba(245, 158, 11, 0.3);
          color: #b45309;
          box-shadow: 0 0 8px rgba(245, 158, 11, 0.1);
        }

        #__chat_widget_root .cw-mode-pill.deep:hover {
          background: linear-gradient(135deg, rgba(245, 158, 11, 0.22) 0%, rgba(217, 119, 6, 0.18) 100%);
          border-color: rgba(245, 158, 11, 0.45);
          box-shadow: 0 0 16px rgba(245, 158, 11, 0.18);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill.deep {
          background: linear-gradient(135deg, rgba(245, 158, 11, 0.2) 0%, rgba(217, 119, 6, 0.15) 100%);
          border-color: rgba(245, 158, 11, 0.35);
          color: #fcd34d;
          box-shadow: 0 0 12px rgba(245, 158, 11, 0.15);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill.deep:hover {
          background: linear-gradient(135deg, rgba(245, 158, 11, 0.3) 0%, rgba(217, 119, 6, 0.25) 100%);
          border-color: rgba(245, 158, 11, 0.5);
          box-shadow: 0 0 20px rgba(245, 158, 11, 0.25);
        }

        /* Guide mode pill */
        #__chat_widget_root .cw-mode-pill.guide {
          background: linear-gradient(135deg, rgba(16, 185, 129, 0.12) 0%, rgba(5, 150, 105, 0.08) 100%);
          border-color: rgba(16, 185, 129, 0.3);
          color: #047857;
        }
        #__chat_widget_root .cw-mode-pill.guide:hover {
          background: linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(5, 150, 105, 0.15) 100%);
          border-color: rgba(16, 185, 129, 0.5);
        }
        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill.guide {
          background: linear-gradient(135deg, rgba(16, 185, 129, 0.18) 0%, rgba(5, 150, 105, 0.12) 100%);
          border-color: rgba(16, 185, 129, 0.35);
          color: #34d399;
        }

        /* Enhance mode pill */
        #__chat_widget_root .cw-mode-pill.enhance {
          background: linear-gradient(135deg, rgba(139, 92, 246, 0.12) 0%, rgba(109, 40, 217, 0.08) 100%);
          border-color: rgba(139, 92, 246, 0.3);
          color: #6d28d9;
        }
        #__chat_widget_root .cw-mode-pill.enhance:hover {
          background: linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(109, 40, 217, 0.15) 100%);
          border-color: rgba(139, 92, 246, 0.5);
        }
        :global(body.dark-skin) #__chat_widget_root .cw-mode-pill.enhance {
          background: linear-gradient(135deg, rgba(139, 92, 246, 0.18) 0%, rgba(109, 40, 217, 0.12) 100%);
          border-color: rgba(139, 92, 246, 0.35);
          color: #c4b5fd;
        }

        #__chat_widget_root .cw-mode-item-head {
          display: inline-flex;
          align-items: flex-start;
          gap: 10px;
          min-width: 0;
        }

        #__chat_widget_root .cw-mode-item-ico {
          width: 16px;
          height: 16px;
          flex: 0 0 auto;
          opacity: 0.9;
          margin-top: 1px;
        }

        /* AG-UI Brand/Title styling */
        #__chat_widget_root .cw-title {
          display: inline-flex;
          align-items: baseline;
          gap: 6px;
          font-size: 17px;
          font-weight: 700;
          line-height: 1.05;
          color: #1e293b;
          text-shadow: none;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-title,
        :global(.dark) #__chat_widget_root .cw-title {
          color: #e2e8f0;
          text-shadow: 0 0 20px rgba(99, 102, 241, 0.3);
        }

        #__chat_widget_root .cw-title-fade {
          opacity: 0.55;
          font-weight: 600;
        }

        #__chat_widget_root .cw-md > :first-child { margin-top: 0; }
        #__chat_widget_root .cw-md > :last-child { margin-bottom: 0; }
        #__chat_widget_root .cw-md p { margin: 0.55rem 0; }

        @media (max-width: 520px) {
          #__chat_widget_root .cw-bubble-bot {
            max-width: 96%;
            padding: 9px 12px 12px;
          }
          #__chat_widget_root .cw-title { font-size: 16px; }
        }

        #__chat_widget_root .cw-chev {
          width: 22px;
          height: 22px;
          opacity: 0.95;
          margin-left: 2px;
          transition: transform 160ms ease, filter 160ms ease;
        }

        #__chat_widget_root .cw-chev.open {
          transform: rotate(180deg);
          filter: drop-shadow(0 0 6px rgba(99, 102, 241, 0.7));
        }

        /* AG-UI Mode Menu */
        #__chat_widget_root .cw-mode-menu {
          position: absolute;
          top: calc(100% + 6px);
          right: auto;
          left: 0;
          width: min(250px, calc(100vw - 24px));
          z-index: 200;
          border-radius: 12px;
          border: 1px solid rgba(99, 102, 241, 0.2);
          background: rgba(255, 255, 255, 0.98);
          backdrop-filter: blur(16px);
          box-shadow: 
            0 16px 40px rgba(0, 0, 0, 0.12),
            0 0 30px rgba(99, 102, 241, 0.08),
            inset 0 1px 0 rgba(255, 255, 255, 0.8);
          overflow: hidden;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-menu,
        :global(.dark) #__chat_widget_root .cw-mode-menu {
          border-color: rgba(99, 102, 241, 0.3);
          background: rgba(20, 27, 45, 0.98);
          box-shadow: 
            0 20px 50px rgba(0, 0, 0, 0.5),
            0 0 40px rgba(99, 102, 241, 0.2);
        }

        #__chat_widget_root .cw-mode-item {
          width: 100%;
          height: auto !important;
          min-height: 52px;
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 12px;
          padding: 13px 14px;
          overflow: visible;
          line-height: normal;
          background: transparent;
          border: none;
          cursor: pointer;
          text-align: left;
          color: #1e293b;
          transition: background-color 150ms ease;
        }

        #__chat_widget_root .cw-mode-item::before,
        #__chat_widget_root .cw-mode-item::after {
          content: none !important;
          display: none !important;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-item,
        :global(.dark) #__chat_widget_root .cw-mode-item {
          color: #e2e8f0;
        }

        #__chat_widget_root .cw-mode-item:hover {
          background: rgba(99, 102, 241, 0.15);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-item:hover {
          background: rgba(99, 102, 241, 0.2);
        }

        #__chat_widget_root .cw-mode-left {
          display: flex;
          flex-direction: column;
          flex: 1 1 auto;
          gap: 3px;
          min-width: 0;
        }

        #__chat_widget_root .cw-mode-name {
          font-size: 13px;
          font-weight: 700;
          line-height: 1.1;
          color: #1e293b;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-mode-name,
        :global(.dark) #__chat_widget_root .cw-mode-name {
          color: #e2e8f0;
        }

        #__chat_widget_root .cw-mode-desc {
          display: block;
          font-size: 12px;
          opacity: 0.6;
          line-height: 1.4;
          color: #94a3b8;
          overflow-wrap: anywhere;
        }

        #__chat_widget_root .cw-check {
          width: 16px;
          height: 16px;
          flex: 0 0 auto;
          margin-top: 1px;
          opacity: 0.9;
          color: #818cf8;
        }

        #__chat_widget_root .cw-textbox {
          transition: border-color 120ms ease, box-shadow 120ms ease;
        }

        #__chat_widget_root .cw-textbox:focus {
          border-color: var(--cw-input-border-strong);
          box-shadow: 0 0 0 1px var(--cw-input-border-strong);
        }

        #__chat_widget_root .cw-tour-cta {
          position: sticky;
          top: 10px;
          z-index: 50;
          display: flex;
          justify-content: flex-end;
          pointer-events: none;
        }

        /* AG-UI Tour Button */
        #__chat_widget_root .cw-tour-btn {
          pointer-events: auto;
          border: 1px solid rgba(99, 102, 241, 0.3);
          background: linear-gradient(135deg, rgba(99, 102, 241, 0.15) 0%, rgba(139, 92, 246, 0.1) 100%);
          backdrop-filter: blur(8px);
          box-shadow: 0 4px 16px rgba(99, 102, 241, 0.2) !important;
          color: #c7d2fe;
          border-radius: 10px;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-tour-btn {
          background: linear-gradient(135deg, rgba(99, 102, 241, 0.12) 0%, rgba(139, 92, 246, 0.08) 100%);
          border-color: rgba(99, 102, 241, 0.35);
          color: #c7d2fe;
        }

        #__chat_widget_root .cw-tour-btn {
          transition: all 200ms ease;
        }

        #__chat_widget_root .cw-tour-btn:not(:hover) {
          transition: all 150ms ease;
        }


        #__chat_widget_root .cw-tour-btn:hover {
          background: linear-gradient(135deg, rgba(99, 102, 241, 0.25) 0%, rgba(139, 92, 246, 0.2) 100%);
          border-color: rgba(99, 102, 241, 0.5);
          box-shadow: 0 6px 24px rgba(99, 102, 241, 0.35) !important;
          transform: translateY(-1px);
        }

        #__chat_widget_root .cw-tour-btn:active {
          transform: translateY(0px);
          box-shadow: 0 4px 16px rgba(99, 102, 241, 0.25) !important;
        }

        #__chat_widget_root .cw-tour-btn:focus-visible {
          outline: none;
          box-shadow: 0 0 0 2px var(--ag-accent-glow), 0 6px 24px rgba(99, 102, 241, 0.35) !important;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-tour-btn:hover {
          background: linear-gradient(135deg, rgba(99, 102, 241, 0.22) 0%, rgba(139, 92, 246, 0.18) 100%);
          border-color: rgba(99, 102, 241, 0.5);
          box-shadow: 0 8px 28px rgba(99, 102, 241, 0.4) !important;
          transform: translateY(-1px);
        }

        :global(body.dark-skin) #__chat_widget_root .cw-tour-btn:active {
          transform: translateY(0px);
          box-shadow: 0 5px 18px rgba(99, 102, 241, 0.3) !important;
        }

        :global(body.dark-skin) #__chat_widget_root .cw-tour-btn:focus-visible {
          outline: none;
          box-shadow: 0 0 0 2px var(--ag-accent-glow), 0 8px 28px rgba(99, 102, 241, 0.4) !important;
        }

        /* ============================================================
           ✅ OPTIONAL markdown/message polish (CSS only; no Tailwind needed)
           1) tune list bullets/margins inside .bot-message
           2) override pre/code to avoid inherited white-space: pre-wrap
           ============================================================ */

        #__chat_widget_root .bot-message ul,
        #__chat_widget_root .bot-message ol {
          list-style-position: outside;
          padding-left: 1.25rem;
          margin: 0.5rem 0;
        }

        #__chat_widget_root .bot-message ul {
          list-style-type: disc;
        }

        #__chat_widget_root .bot-message ol {
          list-style-type: decimal;
        }

        #__chat_widget_root .bot-message li {
          margin: 0.25rem 0;
        }

        #__chat_widget_root .bot-message pre {
          white-space: pre;
          word-break: normal;
          overflow-x: auto;

          padding: 10px 12px;
          margin: 0.5rem 0;
          border-radius: 10px;

          background: rgba(15, 23, 42, 0.06);
          border: 1px solid rgba(229, 231, 235, 0.9);
        }

        :global(.dark) #__chat_widget_root .bot-message pre,
        :global(body.dark-skin) #__chat_widget_root .bot-message pre {
          background: rgba(0, 0, 0, 0.25);
          border-color: rgba(55, 65, 81, 0.7);
        }

        #__chat_widget_root .bot-message pre code {
          display: block;
          white-space: inherit;
        }


        /* ===== Markdown extras: headings, rules, KaTeX, code copy header ===== */
        #__chat_widget_root .bot-message h1,
        #__chat_widget_root .bot-message h2,
        #__chat_widget_root .bot-message h3,
        #__chat_widget_root .bot-message h4,
        #__chat_widget_root .bot-message h5,
        #__chat_widget_root .bot-message h6 {
          margin: 0.6rem 0 0.25rem;
          font-weight: 700;
          line-height: 1.25;
        }

        #__chat_widget_root .bot-message hr {
          border: none;
          border-top: 1px solid rgba(229, 231, 235, 0.9);
          margin: 0.75rem 0;
        }

        :global(.dark) #__chat_widget_root .bot-message hr,
        :global(body.dark-skin) #__chat_widget_root .bot-message hr {
          border-top-color: rgba(55, 65, 81, 0.7);
        }

        #__chat_widget_root .cw-codeblock {
          margin: 0.5rem 0;
          border-radius: 12px;
          overflow: hidden;
          border: 1px solid rgba(229, 231, 235, 0.9);
        }

        :global(.dark) #__chat_widget_root .cw-codeblock,
        :global(body.dark-skin) #__chat_widget_root .cw-codeblock {
          border-color: rgba(55, 65, 81, 0.7);
        }

        #__chat_widget_root .cw-codeblock-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 8px 10px;
          font-size: 12px;
          background: rgba(15, 23, 42, 0.06);
        }

        :global(.dark) #__chat_widget_root .cw-codeblock-head,
        :global(body.dark-skin) #__chat_widget_root .cw-codeblock-head {
          background: rgba(0, 0, 0, 0.22);
        }

        #__chat_widget_root .cw-code-copy {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          border: none;
          background: transparent;
          cursor: pointer;
          opacity: 0.9;
          padding: 4px 8px;
          border-radius: 10px;
        }

        #__chat_widget_root .cw-code-copy:hover {
          opacity: 1;
          background: rgba(148, 163, 184, 0.18);
        }

        #__chat_widget_root .bot-message pre.cw-pre {
          margin: 0;
          border: none;
          border-radius: 0;
          background: transparent;
          padding: 10px 12px;
          overflow-x: auto;
        }
        #__chat_widget_root .bot-message :not(pre) > code {
          white-space: pre-wrap;
          padding: 0.12em 0.35em;
          border-radius: 6px;
          background: rgba(15, 23, 42, 0.06);
          border: 1px solid rgba(229, 231, 235, 0.9);
        }

        :global(.dark) #__chat_widget_root .bot-message :not(pre) > code,
        :global(body.dark-skin) #__chat_widget_root .bot-message :not(pre) > code {
          background: rgba(0, 0, 0, 0.2);
          border-color: rgba(55, 65, 81, 0.7);
        }
      `}</style>

      <LogInDialog
        open={showLoginDialog}
        title="Owner Login Required"
        onClose={() => setShowLoginDialog(false)}
        onConfirm={async (email, password) => {
          const { error } = await supabase.auth.signInWithPassword({ email, password })
          if (error) {
            logger.warn("Login failed", error.message)
            return { error: error.message }
          }
          setShowLoginDialog(false)
        }}
      />
    </div>
  )
}

/** Minimized launcher button */
function LauncherButton({ onOpen, onDragStart }) {
  useEffect(() => {
    const root = ensureRoot()
    root.style.pointerEvents = "auto"
  }, [])

  return (
    <button
      type="button"
      onClick={onOpen}
      onMouseDown={onDragStart}
      className="launch-button"
    >
      {/* The box and its label are the launcher as it has always been; only Mr. Pot is alive now. */}
      <MrPotAvatar size="launch" launcher />
      <span className="cw-launch-name"><span className="cw-sr">Chat Bot </span>Mr.Pot</span>
    </button>
  )
}

/** Main ChatWidget export */
export default function ChatWidget() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  useEffect(() => { if (open) trackWidget('chat') }, [open])
  const [guideQuestion, setGuideQuestion] = useState(null)
  const [tourActive, setTourActive] = useState(false)
  const [mounted, setMounted] = useState(false)
  const rootRef = useRef(null)
  const positionRef = useRef(null)
  const dragCleanupRef = useRef(() => {})
  const dragRef = useRef({ dragging: false })
  const tourCollapsedRef = useRef(false)
  const handleClose = () => setOpen(false)

  useEffect(() => {
    const el = ensureRoot()
    rootRef.current = el
    el.style.pointerEvents = "auto"
    const position = createChatPosition(el, window)
    positionRef.current = position
    setMounted(true)
    return () => {
      dragCleanupRef.current()
      position.dispose()
      positionRef.current = null
      el.style.pointerEvents = "none"
    }
  }, [])

  useEffect(() => { positionRef.current?.refresh() }, [mounted, open, tourActive])
  useEffect(() => { resumeAnswerSection() }, [])

  useEffect(() => {
    const collapseForTour = () => {
      if (typeof window === "undefined") return
      setTourActive(true)
      setOpen((prev) => {
        if (prev) tourCollapsedRef.current = true
        return false
      })
    }

    // The tour stepped aside (it is hidden, or its page is going away): the chat comes back only if
    // the tour was what closed it.
    const reopenAfterTour = () => {
      if (typeof window === "undefined") return
      setTourActive(false)
      if (!tourCollapsedRef.current) return
      tourCollapsedRef.current = false
      setOpen(true)
    }
    // The tour finished or was closed: the visitor always lands back in the chat, also when the tour
    // began on another page and this widget never saw it start.
    const openAfterTour = () => {
      if (typeof window === "undefined") return
      setTourActive(false)
      tourCollapsedRef.current = false
      setOpen(true)
    }

    const syncTourVisibility = (event) => {
      if (event?.detail?.active) collapseForTour()
      else reopenAfterTour()
    }

    window.addEventListener("cw:site-tour:start", collapseForTour)
    window.addEventListener("cw:site-tour:end", openAfterTour)
    window.addEventListener("cw:site-tour:visibility", syncTourVisibility)
    return () => {
      window.removeEventListener("cw:site-tour:start", collapseForTour)
      window.removeEventListener("cw:site-tour:end", openAfterTour)
      window.removeEventListener("cw:site-tour:visibility", syncTourVisibility)
    }
  }, [])

  useEffect(() => {
    const openFromGuide = (event) => {
      setGuideQuestion(event?.detail?.question ? { question: String(event.detail.question).slice(0, 1000) } : null)
      setTourActive(false)
      setOpen(true)
    }
    window.addEventListener("cw:chat:open", openFromGuide)
    return () => window.removeEventListener("cw:chat:open", openFromGuide)
  }, [])

  useEffect(() => {
    if (!router?.isReady) return
    const openChatParam = router.query?.openChat
    if (!openChatParam) return

    if (!isHomePageRoute(router.pathname)) {
      router.replace({ pathname: "/", query: { openChat: openChatParam } }, undefined, { shallow: true })
      return
    }

    setOpen(true)

    const { openChat, ...rest } = router.query || {}
    if (router.pathname === "/home/[variant]") delete rest.variant
    router.replace({ pathname: "/", query: rest }, undefined, { shallow: true })
  }, [router])

  const startDrag = (e) => {
    if (e.button != null && e.button !== 0) return
    dragCleanupRef.current()
    dragRef.current.dragging = false
    const point = e.touches ? e.touches[0] : e
    const startX = point.clientX
    const startY = point.clientY
    const { x, y } = positionRef.current?.getOffset() || { x: 0, y: 0 }
    const moveEvent = e.touches ? "touchmove" : "mousemove"
    const upEvent = e.touches ? "touchend" : "mouseup"

    let frame = 0
    let next = { x, y }
    const applyMove = () => {
      frame = 0
      positionRef.current?.moveTo(next)
    }
    const onMove = (ev) => {
      const mp = ev.touches ? ev.touches[0] : ev
      const dx = mp.clientX - startX
      const dy = mp.clientY - startY
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragRef.current.dragging = true
      next = { x: x + dx, y: y + dy }
      if (!frame) frame = window.requestAnimationFrame(applyMove)
    }
    const onUp = () => {
      window.removeEventListener(moveEvent, onMove)
      window.removeEventListener(upEvent, onUp)
      window.removeEventListener("blur", onUp)
      if (frame) {
        window.cancelAnimationFrame(frame)
        applyMove()
      }
      positionRef.current?.persist()
      dragCleanupRef.current = () => {}
    }
    window.addEventListener(moveEvent, onMove)
    window.addEventListener(upEvent, onUp)
    window.addEventListener("blur", onUp)
    dragCleanupRef.current = onUp
  }

  const handleOpen = () => {
    if (dragRef.current.dragging) {
      dragRef.current.dragging = false
      return
    }
    setOpen(true)
  }

  // Only render portal after component is mounted and container is ready
  if (!mounted || !rootRef.current) return null

  return createPortal(
    tourActive ? null : open ? (
      <Fragment>
        <Overlay onClick={handleClose} />
        <ChatWindow onMinimize={handleClose} onDragStart={startDrag} routerPathname={router.pathname} guideQuestion={guideQuestion} />
      </Fragment>
    ) : (
      <LauncherButton onOpen={handleOpen} onDragStart={startDrag} />
    ),
    rootRef.current,
  )
}
