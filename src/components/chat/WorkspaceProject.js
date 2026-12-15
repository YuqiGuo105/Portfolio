import { useEffect, useMemo, useRef, useState } from "react"
import Markdown from "react-markdown"
import { Activity, ArrowUpRight, Check, ChevronDown, CircleCheck, CircleHelp, FileText, Files,
  LoaderCircle, Monitor, MousePointer2, Pause, Play, RotateCw, ShieldCheck, Square, Wrench } from "lucide-react"
import MrPotAvatar from "../MrPotAvatar"
import WorkspaceActivity from "./WorkspaceActivity"
import WorkspaceFrame, {IconButton,readerDocument} from "./WorkspaceFrame"
import s from "./Workspace.module.css"

export const names = {running:"Working",paused:"Paused",manual:"You have control",stopped:"Stopped",complete:"Complete",failed:"Failed"}
const time=n=>Math.floor(n/60)+":"+String(n%60).padStart(2,"0")

// Model output is text only. Only the verified rows can open the reader.
function Answer({text}){
  return <div className={s.answer}>
    <Markdown skipHtml allowedElements={["p","strong","em","ul","ol","li","code","br"]} unwrapDisallowed>{text}</Markdown>
  </div>
}

function Report({task,navigate}){
  const {doc,result}=task
  return <article className={s.report}>
    <div className={s.reportTools}>
      <span className={s.good}><ShieldCheck size={17}/>{result.verified} {result.verified===1?"step":"steps"} checked</span>
    </div>
    <h1>{doc.title}</h1>
    <p>{doc.summary}</p>
    {result.answer&&<Answer text={result.answer}/>}
    {!["agent","brief","tour","videos"].includes(doc.key)&&<button className={s.toPage} onClick={()=>navigate("/work-single/7c3715bf-7722-4df5-9e83-5d7e9493ea2c")}>Portfolio Platform<ArrowUpRight size={15}/></button>}
    {result.gaps.length>0&&<p className={s.warning}>Not established: {result.gaps.join(", ")}</p>}
    {doc.rows.map((r,i)=><section key={i}>
      <strong>{r.gap?<CircleHelp size={17}/>:<CircleCheck size={17}/>} {r.label}
        {result.answer&&result.focus===i&&!r.gap&&<small className={s.focus}>In focus</small>}</strong>
      <p>{r.detail}</p>
      {r.notes?.length>0&&<small>{r.notes.join(" · ")}</small>}
      <button className={s.toPage} onClick={()=>navigate(r.path||"step:"+i)}>Open in Computer<ArrowUpRight/></button>
      {!r.path&&r.url&&<a href={r.url} target="_blank" rel="noopener noreferrer">{doc.key==="brief"?r.service:"View listing"}<ArrowUpRight size={14}/></a>}
    </section>)}
    {doc.suggestions?.map(item=><button key={item.path} className={s.toPage} onClick={()=>navigate(item.path)}><Play/>{item.label}</button>)}
    <small>Checked against the displayed documents, not a live production trace.</small>
  </article>
}

function Progress({task}){
  return <>
    <ol className={s.steps}>
      {task.steps.map((name,i)=>{
        const ready=task.result||i<task.phase
        const active=!ready&&i===task.phase
        return <li key={i} className={ready?s.completed:active?s.current:""}>
          <i>{ready?<Check size={13} strokeWidth={3}/>:active&&task.status==="running"?<LoaderCircle className={s.spin} size={15}/>:i+1}</i>
          <div>{i===2&&task.doc?task.doc.title:name}
          {i===2&&task.phase>=i&&task.doc&&<small>{task.index+1} of {task.doc.rows.length} · {task.doc.rows[task.index].label}</small>}
          {ready&&i===0&&<small>{task.doc?.planner||(task.goal.match(/https:\/\//)?"Read-only connector":"Local workflow")}</small>}
          {ready&&i===1&&task.doc&&<small>{task.doc.researchers?[...new Set(task.doc.rows.map(r=>r.service))].join(" + "):new URL(task.doc.source).host}</small>}
          {ready&&i===3&&<small>{task.doc.rows.length} {task.doc.rows.length===1?"step":"steps"} checked</small>}</div>
        </li>
      })}
    </ol>
    <small>{time(task.elapsed)}{task.retries>0?" · Retries: "+task.retries:""}</small>
  </>
}


function ToolActivity({task}){
  if(!task.calls.length)return null
  const group=call=>call.selected?"Selected by Mr. Pot":call.source==="Mr Pot"?"Agent service":"Local processing"
  return <details className={s.toolList}>
    <summary><Wrench size={15}/>{task.calls.length} tool {task.calls.length===1?"call":"calls"}<ChevronDown size={14}/>
      <small>{task.doc?.planner}</small>
    </summary>
    {task.calls.map((call,i)=>{
      const {name,status,source,ms}=call
      return <section key={i}>
        {task.live&&(!i||group(task.calls[i-1])!==group(call))&&<strong>{group(call)}</strong>}
        <div data-status={status}>
          <span>{name}{source==="Mr Pot"?" · Agent":""}</span>
          <small>{status}{ms!=null?" · "+(ms>=1000?(ms/1000).toFixed(1)+" s":(ms||"<1")+" ms"):""}</small>
        </div>
      </section>
    })}
  </details>
}

function BrowserPeek({task,watch}){
  const index=task.result?.focus??task.index
  const row=task.doc.rows[index]
  const path=row.path||"step:"+index
  const src=useMemo(()=>readerDocument(path,task.doc),[path,task.doc])
  return <div className={s.peek}>
    <div className={s.mini} aria-hidden="true" inert="">
      <iframe sandbox="allow-same-origin" referrerPolicy="no-referrer" title="Page preview" tabIndex={-1} srcDoc={src}/>
    </div>
    <button onClick={watch} aria-label="Open browser">
      <strong><Monitor/>Open browser<ArrowUpRight/></strong>
      <span>{index+1} / {task.doc.rows.length} · {row.label}</span>
    </button>
  </div>
}

function Conversation({task,runs,openRun,show,start,busy,watch,autoOpen,setAutoOpen,tools,visible}){
  const scroll=useRef(null)
  useEffect(()=>{
    const node=scroll.current
    node.scrollTop=node.querySelector("[data-current-goal]").offsetTop
  },[task.id])
  const active=!["complete","stopped","failed"].includes(task.status)
  const reading=task.phase===2&&task.doc
  const last=task.doc?.rows[task.index]
  const verified=task.log.filter(e=>e.kind==="read")
  return <section className={s.chat} aria-label="Project chat">
    <div className={s.chatScroll} ref={scroll}>
      {runs.slice().reverse().map(run=>run.id!==task.id&&run.start<=task.start&&
        <div key={run.id} className={s.turn}>
          <p className={s.question}>{run.goal}</p>
          <p>{run.summary||names[run.status]}</p>
          <button onClick={()=>openRun(run.id,run.status==="complete")}><FileText/>{run.title||"Task details"}<ArrowUpRight/></button>
        </div>)}
      <p data-current-goal className={s.question}>{task.goal}</p>
      <div className={s.author}><MrPotAvatar size="medium" state={active?"working":"idle"}/><strong>Mr Pot</strong></div>
      {task.error?<p className={s.warning}>{task.error}</p>:<p className={s.reply}>
        {task.result?task.live?"Walkthrough complete":task.doc.summary:active?reading?"Reading: "+last.label:task.steps[task.phase]:"Task stopped."}
      </p>}
      {task.plan&&<ol className={s.agentPlan} aria-label="Mr. Pot plan">
        {task.plan.map((step,i)=>{
          const singleFlow=task.doc&&task.doc.key!=="agent"
          const checked=singleFlow?verified.length===task.doc.rows.length:verified.some(read=>read.index===i)
          const current=reading&&(singleFlow||task.index===i)&&!checked&&active
          return <li key={step.label} aria-current={current?"step":undefined} data-checked={checked}>
            <i>{checked?<Check size={13}/>:current?<LoaderCircle size={14} className={task.status==="running"?s.spin:""}/>:i+1}</i>
            <span>{step.label}</span>
          </li>
        })}
      </ol>}
      {tools&&<ToolActivity task={task}/>}
      {task.doc&&watch&&visible&&<div className={s.watch}>
        <BrowserPeek task={task} watch={watch}/>
        {active&&<label><input type="checkbox" checked={autoOpen} onChange={e=>setAutoOpen(e.target.checked)}/>Open when done</label>}
      </div>}
      <details className={s.progress} open={active&&!task.live}>
        <summary aria-label="Task progress">
          {task.status==="running"?<LoaderCircle className={s.spin}/>:task.result?<CircleCheck/>:<Activity/>}
          <strong>{names[task.status]}</strong><span>{task.phase+1} / 5</span><ChevronDown/>
        </summary>
        <Progress task={task}/>
      </details>
      {task.result&&<>
        {task.result.answer?<Answer text={task.result.answer}/>:<p className={s.finding}>{task.doc.rows[task.result.focus].detail}</p>}
        {task.result.agentUnavailable&&<small>Mr Pot unavailable. Showing portfolio evidence only.</small>}
        {task.result.gaps.length>0&&<small>Not established: {task.result.gaps.join(", ")}</small>}
        <button className={s.fileLink} onClick={()=>show("files")} aria-label="View report">
          <FileText/><span><strong>{task.doc.title}</strong><small>Markdown · {task.result.verified} checked</small></span><ArrowUpRight/>
        </button>
      </>}
      {active&&verified.length>0&&<div className={s.lastCheck}>
        <small><Check/>{verified.at(-1).agent}</small><p>{verified.at(-1).message}</p>
      </div>}
      {!active&&!task.result&&<button disabled={busy} onClick={()=>start(task.goal)}><RotateCw/>Run again</button>}
    </div>
  </section>
}

function focusPath(task){
  const index=task.result.focus
  return task.doc.rows[index].path||"step:"+index
}

export default function WorkspaceProject({task,runs,visible,compact,send,busy,start,openRun,panel,show,blocked,settings,change}){
  const [visit,setVisit]=useState(null)
  const [focus,setFocus]=useState(false)
  const [followFrom,setFollowFrom]=useState(null)
  useEffect(()=>{setFocus(false)},[panel])
  const reports=runs.filter(run=>run.status==="complete")
  const active=["running","paused","manual"].includes(task.status)
  const reader=panel==="computer"||panel==="video"
  const holding=useRef(false)
  // An unfollowed, visible reader belongs to the visitor. The same task can
  // still read in the background if the visitor never opens this tab.
  useEffect(()=>{
    if(!active||busy||!visible||!reader||blocked||task.phase!==2||task.doc.key==="videos")return
    if(!settings.follow&&task.status==="running"){
      holding.current=true
      send({action:"take"})
    }else if(settings.follow&&holding.current&&task.status==="manual"){
      holding.current=false
      send({action:"resume"})
    }
  },[active,blocked,busy,reader,send,settings.follow,task.doc,task.phase,task.status,visible])
  // One task, one jump. Never interrupt a different panel or reopen history.
  useEffect(()=>{
    if(!followFrom)return
    if(!visible||blocked||panel!==followFrom){setFollowFrom(null);return}
    if(active)return
    setFollowFrom(null)
    if(task.result){
      if(task.doc.key!=="videos")setVisit({path:focusPath(task)})
      show("computer")
    }
  },[active,followFrom,blocked,panel,show,task,visible])
  function watch(){
    if(task.result&&task.doc.key!=="videos")setVisit({path:focusPath(task)})
    show("computer")
  }
  async function review(path){
    if(active&&task.status!=="manual"&&task.phase===2&&!await send({action:"take"}))return
    setVisit({path})
    show("computer")
  }
  const controls=active?<div className={s.controls}>
    <span className={s.status} data-state={task.status}>{names[task.status]}</span>
    {reader&&task.phase===2&&task.status!=="manual"&&
      <button disabled={busy} onClick={()=>send({action:"take"})}><MousePointer2/>Take over</button>}
    <button disabled={busy} onClick={()=>{
      if(task.status==="manual"&&!settings.follow){
        holding.current=false
        change("follow",true)
      }
      send({action:task.status==="running"?"pause":"resume"})
    }}>
      {task.status==="running"?<><Pause/>Pause</>:<><Play/>Resume</>}
    </button>
    <IconButton name="Stop" icon={Square} disabled={busy} className={s.stop} onClick={()=>send({action:"stop"})}/>
  </div>:compact&&reader&&(task.doc?.guided||task.live)&&task.result&&<div className={s.controls}>
    <span className={s.status} data-state="complete">{task.live?"Complete":"Tour complete"}</span>
    <button onClick={()=>show("files")}><FileText/>View report</button>
  </div>
  return <div className={s.project} hidden={!visible} data-focus={focus&&!compact} data-chat={panel==="chat"}>
    <div className={s.conversation} id={task.id+"-chat"} hidden={compact&&panel!=="chat"}>
      <Conversation {...{task,runs,openRun,show,start,busy}} watch={reader?null:watch}
        visible={visible&&(!compact||panel==="chat")} tools={settings.tools}
        autoOpen={!!followFrom} setAutoOpen={enabled=>setFollowFrom(enabled?panel:null)}/>
    </div>
    <div className={s.display} hidden={panel==="chat"}>
      <div className={s.pane} hidden={panel!=="activity"}>
        <WorkspaceActivity task={task} review={review} busy={busy} visible={visible&&panel==="activity"} tools={settings.tools} watch={compact?watch:null}/>
      </div>
      <div className={s.pane} hidden={!reader}>
        {task.doc?<WorkspaceFrame task={task} send={send} visit={visit} onTask={start}
          visible={visible&&reader} media={panel==="video"} focus={focus} toggleFocus={()=>setFocus(!focus)}/>:
          <div className={s.empty} role="status">{active&&task.live?<LoaderCircle className={s.spin}/>:<Monitor/>}
            {task.live&&active?<><strong>Mr. Pot</strong><small>{task.log.at(-1)?.message||"Connecting…"}</small></>:
              task.error|| (active?task.steps[task.phase]:"No document opened")}
            {task.error&&<button onClick={()=>show("chat")}><ArrowUpRight/>Back to chat</button>}
            {active&&task.log.filter(e=>e.kind==="search").map(e=><small key={e.agent}>{e.agent} · Searching</small>)}
          </div>}
      </div>
      {panel==="files"&&<>
        {reports.length>Number(!!task.result)&&<label className={s.filePicker}>
          <Files size={16}/>
          <select aria-label="Project reports" value={task.id} onChange={e=>openRun(e.target.value,true)}>
            {!task.result&&<option value={task.id}>Current task</option>}
            {reports.map((run,i)=><option key={run.id} value={run.id}>{reports.length-i}. {run.title} · {run.goal}</option>)}
          </select>
        </label>}
        {task.result?<Report task={task} navigate={review}/>:
          <div className={s.empty}><FileText/>{active?"Report pending":"No report"}</div>}
      </>}
    </div>
    {controls}
  </div>
}
