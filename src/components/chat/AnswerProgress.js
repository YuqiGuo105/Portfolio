import { useEffect, useState } from "react"
import { BookOpen, Brain, Cable, Clock, Compass, Pen, Search, ShieldCheck, Wrench } from "lucide-react"

const ICONS = {
  Connection: Cable, Queue: Clock, Intent: Compass, Planning: Compass,
  "Safety check": ShieldCheck, "Output safety": ShieldCheck,
  Research: Search, Retrieval: Search, Sources: BookOpen, Context: BookOpen,
  "Tool call": Wrench, Preparing: Pen, Generation: Pen,
}

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.floor((now - since) / 1000)
  return seconds >= 1 ? <span className="cw-progress-time" aria-hidden="true">{seconds} s</span> : null
}

export default function AnswerProgress({ stage, since, sourceCount = 0 }) {
  const Icon = ICONS[stage.label] || Brain
  const writing = Icon === Pen
  const checking = stage.label === "Output safety"
  const motion = writing ? "write" : checking ? "check" : "think"
  return (
    <div className="cw-progress" data-motion={motion}>
      <span className="cw-progress-icon" key={motion} aria-hidden="true">
        <Icon size={writing ? 16 : 18} strokeWidth={1.9} />
      </span>
      <div className="cw-progress-copy">
        <div className="cw-progress-label" role="status">
          <span className="cw-progress-word">{stage.doing}</span>
          {motion === "think" && <span className="cw-progress-dots" aria-hidden="true"><i /><i /><i /></span>}
        </div>
        {sourceCount > 0 && (
          <div className="cw-progress-sources">
            <BookOpen size={13} aria-hidden="true" />
            {sourceCount} {sourceCount === 1 ? "source" : "sources"} found
          </div>
        )}
      </div>
      {Number.isFinite(since) && <Elapsed since={since} />}
    </div>
  )
}
