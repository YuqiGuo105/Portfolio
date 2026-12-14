import { useEffect, useId, useRef, useState } from "react"
import { BookOpen, Check, ChevronDown, Copy, LockKeyhole, MapPin, Timer, UserRound, X } from "lucide-react"
import { answerProfiles, isSourceLinked } from "../../lib/chatEvidence.mjs"
import { socialProfiles } from "../../lib/socialProfiles.mjs"
import { formatCost, formatCount, formatMs } from "../../lib/chatRunSummary.mjs"
import { AnswerLinkRow } from "./AnswerMarkdown"
import { readableUrl } from "./linkMeta.mjs"
import ResearchSteps from "./ResearchSteps"

function CopyButton({ text, label, className = "cw-act cw-act-icon", size = 15 }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {}
  }
  return (
    <button type="button" className={className} onClick={copy} aria-label={copied ? "Copied" : label} title={copied ? "Copied" : label}>
      {copied ? <Check size={size} aria-hidden="true" /> : <Copy size={size} aria-hidden="true" />}
    </button>
  )
}

// The thumb of a verdict. It is the Lucide thumb drawn in two parts, hand first and cuff line on
// top, so that a chosen thumb can be filled and still show where the cuff ends, and so that the
// hand can swing on its wrist. Turned half round it is the thumb down.
function Thumb({ down = false }) {
  return (
    <svg className="cw-thumb" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <g transform={down ? "rotate(180 12 12)" : undefined}>
        <path className="cw-thumb-hand" d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
        <path className="cw-thumb-cuff" d="M7 10v12" />
      </g>
    </svg>
  )
}

function Source({ source, index, answer }) {
  const [open, setOpen] = useState(false)
  const host = (() => { try { return new URL(source.url).hostname.replace(/^www\./, "") } catch { return "" } })()
  const excerpt = !source.sourceRequiresLogin && source.snippet ? source.snippet.trim() : ""
  return (
    <li className="cw-source">
      <span className="cw-source-n" aria-hidden="true">{index + 1}</span>
      <div className="cw-source-body">
        <a className="cw-source-title" href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
        <div className="cw-source-meta">
          <span>{host}</span>
          <span>{isSourceLinked(answer, source.url) ? "Linked in the answer" : "Read for context"}</span>
          {source.sourceRequiresLogin ? <span className="cw-source-lock"><LockKeyhole size={11} aria-hidden="true" />Sign in to read</span> : null}
          {excerpt ? (
            <button type="button" className="cw-source-more" onClick={() => setOpen(value => !value)} aria-expanded={open}>
              {open ? "Hide excerpt" : "Excerpt"}
            </button>
          ) : null}
        </div>
        {open ? <blockquote className="cw-source-quote">{excerpt}</blockquote> : null}
      </div>
    </li>
  )
}

function RunRecord({ steps, totals, runId, research }) {
  const longest = Math.max(1, ...steps.map(step => step.durationMs || 0))
  const usage = [
    totals.inputTokens != null || totals.outputTokens != null
      ? `${formatCount((totals.inputTokens || 0) + (totals.outputTokens || 0))} tokens` : "",
    formatCost(totals.costUsd),
  ].filter(Boolean)
  return (
    <div className="cw-run">
      {research?.steps.length ? (
        <section className="cw-run-part">
          <h4 className="cw-run-head">Research</h4>
          <ResearchSteps items={research.steps} label="Research steps" />
        </section>
      ) : null}
      {research?.plan.length ? (
        <section className="cw-run-part">
          <h4 className="cw-run-head">Plan</h4>
          <ResearchSteps items={research.plan} label="Plan" />
        </section>
      ) : null}
      {research && steps.length ? <h4 className="cw-run-head cw-run-head-timing">Timing</h4> : null}
      <ol className="cw-run-steps">
        {steps.map(step => (
          <li key={step.key} className={`cw-run-step is-${step.status}`}>
            <span className="cw-run-name">{step.tool ? <code>{step.label}</code> : step.label}</span>
            <span className="cw-run-bar" aria-hidden="true">
              {step.durationMs != null ? <i style={{ width: `${Math.max(3, (step.durationMs / longest) * 100)}%` }} /> : null}
            </span>
            <span className="cw-run-time">
              {step.status === "failed" ? "Failed" : step.status === "running" ? "Running" : step.status === "incomplete" ? "Not finished" : formatMs(step.durationMs) || "Done"}
            </span>
            {step.inputTokens != null || step.outputTokens != null || step.costUsd != null ? (
              <span className="cw-run-usage">
                {step.inputTokens != null || step.outputTokens != null
                  ? `${formatCount(step.inputTokens) || "–"} tokens in, ${formatCount(step.outputTokens) || "–"} out` : ""}
                {step.costUsd != null ? `${step.inputTokens != null || step.outputTokens != null ? ", " : ""}about ${formatCost(step.costUsd)}` : ""}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="cw-run-foot">
        <span>
          {`${steps.length} step${steps.length === 1 ? "" : "s"}${totals.wallMs != null ? `, answered in ${formatMs(totals.wallMs)}` : ""}`}
          {usage.length ? `, ${usage.join(", ")}` : ""}
        </span>
        {runId ? (
          <span className="cw-run-id">
            <span>Run</span><code title={runId}>{runId.slice(0, 8)}</code>
            <CopyButton text={runId} label="Copy the run ID" className="cw-run-copy" size={12} />
          </span>
        ) : null}
      </div>
    </div>
  )
}

/**
 * The line under a finished answer: what it was based on, how it was produced, a verdict and copy.
 * One panel is open at a time, so an answer never ends in a stack of disclosures.
 */
export default function AnswerFooter({ question = "", content = "", sources = [], steps = [], totals = {}, runId = "", guide = null, research = null, feedback = null, feedbackPending = false, onFeedback = null }) {
  const [panel, setPanel] = useState(null)
  const id = useId()
  const toggle = name => setPanel(current => current === name ? null : name)
  // A verdict shows the moment it is pressed, while it is being saved; once the save is over the
  // buttons follow what was actually stored, so a failed save falls back by itself.
  const [pressed, setPressed] = useState(undefined)
  // The button that plays its press animation: only a verdict just given, never one taken back
  // and never one that was already there when the answer was drawn.
  const [cheer, setCheer] = useState(null)
  const cheerTimer = useRef(null)
  useEffect(() => { if (!feedbackPending) setPressed(undefined) }, [feedbackPending, feedback])
  useEffect(() => () => clearTimeout(cheerTimer.current), [])
  const shown = pressed === undefined ? feedback : pressed
  const press = verdict => {
    const next = feedback === verdict ? null : verdict
    setPressed(next)
    clearTimeout(cheerTimer.current)
    setCheer(next)
    if (next) cheerTimer.current = setTimeout(() => setCheer(null), 900)
  }
  const hasRun = steps.length > 0 || Boolean(runId) || Boolean(research)
  const stepCount = steps.length ? `${steps.length} step${steps.length === 1 ? "" : "s"}` : "Run details"
  if (!content.trim() && !sources.length && !hasRun) return null
  const profiles = sources.length && panel !== "sources" ? [] : answerProfiles(socialProfiles, sources, question, content)

  return (
    <div className="cw-foot">
      <div className="cw-acts">
        {sources.length || profiles.length ? (
          <button type="button" className={`cw-act${panel === "sources" ? " is-open" : ""}`} onClick={() => toggle("sources")}
            aria-expanded={panel === "sources"} aria-controls={`${id}-sources`}>
            {sources.length ? (
              <><BookOpen size={15} aria-hidden="true" /><span>Sources</span><span className="cw-act-n">{sources.length}</span></>
            ) : (
              <><UserRound size={15} aria-hidden="true" /><span>Profiles</span></>
            )}
            <ChevronDown className="cw-act-chev" size={13} aria-hidden="true" />
          </button>
        ) : null}
        {hasRun ? (
          <button type="button" className={`cw-act${panel === "run" ? " is-open" : ""}`} onClick={() => toggle("run")}
            aria-expanded={panel === "run"} aria-controls={`${id}-run`}
            aria-label={`How this answer was produced: ${stepCount}${totals.wallMs != null ? ` in ${formatMs(totals.wallMs)}` : ""}`}>
            {totals.failed ? <X size={15} aria-hidden="true" /> : <Timer size={15} aria-hidden="true" />}
            <span>{totals.failed ? "Failed" : totals.wallMs != null ? formatMs(totals.wallMs) : stepCount}</span>
            <ChevronDown className="cw-act-chev" size={13} aria-hidden="true" />
          </button>
        ) : null}
        {guide ? (
          <button type="button" className="cw-act" onClick={guide.onStart} title={guide.hint || undefined}>
            <MapPin size={15} aria-hidden="true" />
            <span>{guide.label}</span>
          </button>
        ) : null}
        {content.trim() ? (
          <span className="cw-act-end">
            {/* Pressing the one already chosen takes it back. */}
            {onFeedback ? (
              <>
                <button type="button" className={`cw-act cw-act-icon cw-act-rate cw-act-up${shown === "up" ? " is-chosen" : ""}${cheer === "up" ? " is-cheer" : ""}`} aria-pressed={feedback === "up"}
                  disabled={feedbackPending} aria-busy={feedbackPending} title={feedbackPending ? "Saving rating" : "Good answer"}
                  onClick={() => { press("up"); onFeedback(feedback === "up" ? null : "up") }} aria-label="Good answer">
                  <Thumb />
                  {cheer === "up" ? <span className="cw-burst" aria-hidden="true" /> : null}
                </button>
                <button type="button" className={`cw-act cw-act-icon cw-act-rate cw-act-down${shown === "down" ? " is-chosen" : ""}${cheer === "down" ? " is-cheer" : ""}`} aria-pressed={feedback === "down"}
                  disabled={feedbackPending} aria-busy={feedbackPending} title={feedbackPending ? "Saving rating" : "Not helpful"}
                  onClick={() => { press("down"); onFeedback(feedback === "down" ? null : "down") }} aria-label="Not helpful">
                  <Thumb down />
                </button>
              </>
            ) : null}
            <CopyButton text={content} label="Copy the answer" />
          </span>
        ) : null}
      </div>

      {panel === "sources" ? (
        <div id={`${id}-sources`} className="cw-panel">
          {sources.length ? (
            <ol className="cw-sources" aria-label="Sources for this answer">
              {sources.map((source, index) => <Source key={source.url} source={source} index={index} answer={content} />)}
            </ol>
          ) : null}
          {profiles.length ? (
            <div className="cw-profiles" role="group" aria-labelledby={`${id}-profiles`}>
              <span id={`${id}-profiles`} className="cw-profiles-title">Yuqi’s profiles</span>
              {profiles.map(({ id, label, url }) => (
                <AnswerLinkRow key={id} href={url} kind={id} title={label} detail={readableUrl(url)} external />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {panel === "run" ? (
        <div id={`${id}-run`} className="cw-panel" role="group" aria-label="How this answer was produced">
          <RunRecord steps={steps} totals={totals} runId={runId} research={research} />
        </div>
      ) : null}
    </div>
  )
}
