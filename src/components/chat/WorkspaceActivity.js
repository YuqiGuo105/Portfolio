import { useRef, useEffect, useState } from "react"
import { ArrowUpRight, BookOpen, Check, FilePenLine, Layers, ListChecks, Search, ShieldCheck, SquareMousePointer } from "lucide-react"
import s from "./Workspace.module.css"

const actors = {
  Planner: ListChecks, Research: Search, Verifier: ShieldCheck, Writer: FilePenLine,
  "Project researcher": BookOpen, "Architecture researcher": Layers, User: SquareMousePointer,
}
const stamp=ms=>Math.floor(ms/60000)+":"+String(Math.floor(ms/1000)%60).padStart(2,"0")
const actions={take:"Took control of the reader",pause:"Paused the task",resume:"Resumed the task",stop:"Stopped the task"}

// A row becomes navigable only after the runner matched the displayed passage.
export default function WorkspaceActivity({task,review,busy,visible,tools,watch}){
  const list=useRef(null)
  const follow=useRef(true)
  const confirmed=new Set(task.log.filter(e=>e.kind==="read").map(e=>e.index))
  const [filter,setFilter]=useState("")
  const timeline=task.log.filter(e=>e.kind==="tool"?tools:e.kind==="search"?!task.doc:e.kind!=="open"||!confirmed.has(e.index))
  const agents=[...new Set(timeline.map(e=>e.agent))]
  const currentFilter=agents.includes(filter)?filter:""
  const events=currentFilter?timeline.filter(e=>e.agent===currentFilter):timeline
  useEffect(()=>{
    const node=list.current
    if(visible&&follow.current)node.scrollTop=node.scrollHeight
  },[task.log.length,visible,filter])
  return <section className={s.activity} aria-label="Agent activity">
    <div className={s.activityTitle}>
      <strong>Agent activity</strong>
      <select aria-label="Filter activity by agent" value={currentFilter} onChange={e=>{follow.current=true;setFilter(e.target.value)}}>
        <option value="">All activity</option>
        {agents.map(name=><option key={name} value={name}>{name}</option>)}
      </select>
    </div>
    {watch&&task.doc&&<button className={s.openReader} onClick={watch}>Open browser<ArrowUpRight/></button>}
    <div className={s.feed} ref={list} onScroll={e=>{
      const node=e.currentTarget
      follow.current=node.scrollHeight-node.scrollTop-node.clientHeight<30
    }}>
      {events.map(({agent,message,time,index,kind,status,ms},i)=>{
        const Icon=actors[agent]||BookOpen
        const read=kind==="read"
        const row=task.doc?.rows[index]
        const current=task.phase===2&&task.index===index&&["running","paused","manual"].includes(task.status)
        const label=agent==="Coordinator"&&message==="complete"?"Report ready":agent==="User"?actions[message]||message:message
        return <div className={s.event} key={i} data-current={current||undefined}
          data-tone={agent==="Architecture researcher"?"purple":agent==="Project researcher"?"blue":undefined}>
          <i><Icon size={15}/></i>
          <div>
            <div className={s.eventHead}><strong>{agent}</strong><time>{stamp(time)}</time></div>
            {read?<button type="button" title="Review in Computer" className={s.evidence} disabled={busy} onClick={()=>review(row.path||"step:"+index)}>
              <Check/><span>{label}</span><ArrowUpRight/>
            </button>:<p>{kind==="open"?"Opening ":null}{label}
              {kind==="tool"&&<small> · {status} · {ms||"<1"} ms</small>}</p>}
            {read&&current&&<p className={s.excerpt}>{row.detail}</p>}
          </div>
        </div>
      })}
    </div>
  </section>
}
