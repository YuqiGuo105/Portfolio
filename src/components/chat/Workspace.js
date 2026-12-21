import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ArrowUp, ArrowDownToLine, ArrowLeft, ChevronRight, House,
  ChevronDown, FileText, History, Plus, X, LoaderCircle, FolderOpen, MessageCircle, Activity, Files, Monitor, Video, Settings2 } from "lucide-react"
import MrPotAvatar from "../MrPotAvatar"
import WorkspaceFrame, {IconButton} from "./WorkspaceFrame"
import WorkspaceProject, {names} from "./WorkspaceProject"
import {createWorkspace} from "../../lib/workspace/runtime.mjs"
import {liveEnabled} from "../../lib/workspace/livePlan.mjs"
import {browserDiagnostics} from "../../lib/browserDiagnostics"
import {isGuidedTour,workspaceTasks} from "./workspaceTasks.mjs"
import s from "./Workspace.module.css"

const done = t => !t || ["complete","stopped","failed"].includes(t.status)
const portfolio = [["Projects","/projects"],["Experience","/experience"],["Writing","/blogs"],["Videos","/videos"]]
function download({markdown,name}){
  const url=URL.createObjectURL(new Blob([markdown],{type:"text/markdown;charset=utf-8"}))
  const a=document.createElement("a")
  a.href=url
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}

function usePopover(){
  const menu=useRef(null)
  const [open,setOpen]=useState(false)
  useEffect(()=>{
    if(!open)return
    const outside=e=>{if(!menu.current?.contains(e.target))setOpen(false)}
    const escape=e=>{
      if(e.key==="Escape"){e.preventDefault();setOpen(false);menu.current?.firstElementChild.focus()}
    }
    document.addEventListener("pointerdown",outside)
    document.addEventListener("focusin",outside)
    document.addEventListener("keydown",escape)
    return ()=>{
      document.removeEventListener("pointerdown",outside)
      document.removeEventListener("focusin",outside)
      document.removeEventListener("keydown",escape)
    }
  },[open])
  return {menu,open,setOpen}
}

const settingsKey="mr-pot-workspace-controls"
const modes=["Auto","Always","Manual"]
function getSettings(){
  let saved
  try{saved=JSON.parse(localStorage.getItem(settingsKey))}catch{ /* Storage is optional. */ }
  return {browser:modes.includes(saved?.browser)?saved.browser:"Auto",follow:saved?.follow!==false,tools:saved?.tools!==false,local:saved?.local===true}
}

function Settings({settings,change}){
  const {menu,open,setOpen}=usePopover()
  return <div ref={menu} className={s.settings}>
    <IconButton icon={Settings2} name="Workspace settings" aria-expanded={open} onClick={()=>setOpen(!open)}/>
    {open&&<section className={s.options} aria-label="Workspace settings">
      <strong>Show browser</strong>
      <div role="group" aria-label="Show browser">
        {modes.map(value=><button key={value} aria-pressed={settings.browser===value}
          onClick={()=>change("browser",value)}>{value}</button>)}
      </div>
      <label>Follow agent<input type="checkbox" checked={settings.follow} onChange={e=>change("follow",e.target.checked)}/></label>
      <label>Show tool activity<input type="checkbox" checked={settings.tools} onChange={e=>change("tools",e.target.checked)}/></label>
      {liveEnabled&&<label>Local mode<input type="checkbox" checked={settings.local} onChange={e=>change("local",e.target.checked)}/></label>}
    </section>}
  </div>
}

function ExportMenu({task,hasReports,onError,report}){
  const {menu,open,setOpen}=usePopover()
  const downloadTask=()=>{
    setOpen(false)
    download({name:"mr-pot-"+task.doc.key+".md",markdown:task.result.markdown})
  }
  return <div className={s.export} ref={menu}>
    <button aria-label="Export .md" aria-expanded={open} onClick={()=>setOpen(!open)} title="Download Markdown"><ArrowDownToLine/><span>Export .md</span><ChevronDown/></button>
    {open&&<div className={s.exportOptions}>
      <button disabled={!task?.result} onClick={downloadTask}><FileText/>Task .md</button>
      <button disabled={!hasReports} onClick={()=>{
        setOpen(false)
        const file=report()
        if(file)download(file)
        else onError("No report available in this session.")
      }}>
        <History/>Session .md
      </button>
      {!hasReports&&<small>No completed tasks yet.</small>}
    </div>}
  </div>
}


function TaskInput({value,update,submit,disabled,follow,input,remaining,live}){
  return <form className={s.composer} onSubmit={e=>{e.preventDefault();submit(value)}}>
    <textarea ref={input} aria-label={follow?"Follow-up task":"Task description"} rows={1} value={value} maxLength={1600}
      placeholder={live?"Ask about the public portfolio…":follow?"Add a task to this project…":"Ask Mr Pot to explore…"} onChange={e=>update(e.target.value)}
      onKeyDown={e=>{
        if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form.requestSubmit()}
      }}/>
    <div>
      {!liveEnabled&&remaining!=null&&(follow?<small><MessageCircle/>Follow-up</small>:<small>{remaining} {remaining===1?"task":"tasks"} left today</small>)}
      <button className={s.primary} disabled={disabled||!value.trim()} aria-label={follow?"Start follow-up":"Start task"}>
        <span>{follow?"Send":"Start task"}</span><ArrowUp/>
      </button>
    </div>
  </form>
}

function WorkspaceTabs({panel,show,active,media,blocked}){
  const items=[["chat","Chat",MessageCircle],["activity","Activity",Activity],["computer","Computer",Monitor],
    ...(media?[["video","Video",Video]]:[]),["files","Files",Files]]
  function handleKeys(e){
    if(!["ArrowRight","ArrowLeft","Home","End"].includes(e.key))return
    e.preventDefault()
    const index=items.findIndex(([value])=>value===panel)
    const target=e.key==="Home"?0:e.key==="End"?items.length-1:(index+(e.key==="ArrowRight"?1:-1)+items.length)%items.length
    show(items[target][0])
    e.currentTarget.children[target].focus()
  }
  return <div className={s.tabs} role="tablist" aria-label="Project views" onKeyDown={handleKeys} inert={blocked?"":undefined}>
    {items.map(([key,label,Icon])=><button role="tab" key={key} aria-selected={panel===key}
      id={"workspace-tab-"+key} aria-controls="workspace-view" tabIndex={panel===key?0:-1}
      onClick={()=>show(key)}><Icon/>{label}{key==="computer"&&active&&<i/>}</button>)}
  </div>
}

function ProjectHistory({projects,openRun}){
  const {menu,open,setOpen}=usePopover()
  return <div ref={menu} className={s.history}>
    <button className={s.portfolioLink} aria-label="My projects" title="My projects" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <History/><span>My projects</span><ChevronDown/>
    </button>
    {open&&<section className={s.recent} aria-label="Recent projects">
      {[...projects.values()].map(runs=>{
        const run=runs[0]
        const root=runs.at(-1)
        return <button key={run.id} onClick={()=>{setOpen(false);openRun(run.id)}}>
          <FolderOpen/>
          <span><strong>{root.title||root.goal}</strong><small>{run.goal}</small></span>
          {runs.length>1&&<small>{runs.length} tasks</small>}
          <span className={s.status} data-state={run.status}>{names[run.status]}</span><ChevronRight/>
        </button>
      })}
    </section>}
  </div>
}

export default function Workspace({onClose,onTaskStatus,visible,createOnOpen=false,computerEntry,deviceId,holdsPlace}){
  const chat=useRef(null)
  chat.current={deviceId,holdsPlace}
  const [runner]=useState(()=>createWorkspace(()=>chat.current))
  const {request}=runner
  useEffect(()=>()=>runner.stop(),[runner])
  const dialog=useRef(null)
  const input=useRef(null)
  const seq=useRef(0)
  const selection=useRef(0)
  const [data,setData]=useState(null)
  const [past,setPast]=useState(null)
  const [tab,setTab]=useState(null)
  const [settings,setSettings]=useState(getSettings)
  const live=liveEnabled&&!settings.local
  const [browser,setBrowser]=useState("Auto")
  function change(key,value){
    const next={...settings,[key]:value}
    setSettings(next)
    try{localStorage.setItem(settingsKey,JSON.stringify(next))}catch{ /* Keep session settings. */ }
  }
  const [view,setView]=useState("library")
  const [drafts,setDrafts]=useState({})
  const [visit,setVisit]=useState(null)
  useEffect(()=>{
    if(!computerEntry&&!createOnOpen)return
    setPast(null)
    setView("library")
    setVisit(computerEntry||{path:"/"})
    setTab(computerEntry?"computer":null)
  },[computerEntry,createOnOpen])
  const [location,setLocation]=useState("/")
  const [error,setError]=useState("")
  const [busy,setBusy]=useState(false)
  const [confirm,setConfirm]=useState(null)
  const [compact,setCompact]=useState(()=>window.matchMedia("(max-width: 820px)").matches)
  const latest=data?.task?.mode==="public"?data.task:null
  const active=!done(latest)
  const task=past?.task||latest
  const projects=new Map()
  for(const entry of data?.history||[]){
    if(entry.mode!=="public")continue
    const group=entry.projectId||entry.id
    if(!projects.has(group))projects.set(group,[])
    projects.get(group).push(entry)
  }
  const boot=useCallback(async()=>{
    const tag=++seq.current
    try{
      const state=await request()
      if(tag!==seq.current)return
      setData(state);setError("")
      if(createOnOpen)requestAnimationFrame(()=>input.current?.focus())
      else if(!computerEntry&&state.task?.mode==="public"&&!done(state.task)){
        setPast(null)
        setView("project")
      }
    }catch(err){setError(err.message)}
  },[createOnOpen,computerEntry,request])
  useEffect(()=>{onTaskStatus(latest?.status)},[latest?.status,onTaskStatus])
  useEffect(()=>{
    if(!visible)return
    const node=dialog.current
    if(!node?.isConnected)return
    const previousFocus=document.activeElement
    let native=false
    if(!node.open&&typeof node.showModal==="function"){
      try{
        node.showModal()
        native=node.open
      }catch(error){
        browserDiagnostics?.report("workspace-render",error,node.dataset.workspace)
      }
    }
    // Some webviews expose showModal but throw when it is called.
    const background=[]
    if(!native){
      for(const el of document.querySelectorAll("#__next, #__chat_widget_root")){
        if(el.contains(node)||el.hasAttribute("inert"))continue
        el.setAttribute("inert","")
        background.push(el)
      }
      node.dataset.fallback=""
      node.setAttribute("open","")
      node.querySelector("button")?.focus()
    }
    const style=document.body.style
    const old=style.overflow
    style.overflow="hidden"
    const screen=window.matchMedia("(max-width: 820px)")
    const layout=()=>{setCompact(screen.matches)}
    const viewport=window.visualViewport
    const fit=()=>{
      if(!viewport||viewport.scale!==1)return
      node.style.setProperty("--available",viewport.height+"px")
      node.style.top=viewport.offsetTop+"px"
    }
    fit()
    if(screen.addEventListener)screen.addEventListener("change",layout)
    else screen.addListener(layout)
    viewport?.addEventListener("resize",fit)
    viewport?.addEventListener("scroll",fit)
    layout()
    boot()
    return ()=>{
      if(screen.removeEventListener)screen.removeEventListener("change",layout)
      else screen.removeListener(layout)
      viewport?.removeEventListener("resize",fit)
      viewport?.removeEventListener("scroll",fit)
      style.overflow=old
      if(native&&typeof node.close==="function")node.close()
      else{
        node.removeAttribute("open")
        delete node.dataset.fallback
        for(const el of background)el.removeAttribute("inert")
        previousFocus?.focus?.()
      }
    }
  },[boot,visible])
  useEffect(()=>{
    if(!active||busy)return
    let disposed=false,timer
    async function tick(){
      const tag=seq.current
      try{
        const state=await request()
        if(!disposed&&tag===seq.current){
          setData(state)
          setError(msg=>!state.task?"Session expired.":msg==="Connection lost. Reconnecting…"?"":msg)
        }
      }catch{if(!disposed)setError("Connection lost. Reconnecting…")}
      if(!disposed)timer=setTimeout(tick,document.hidden?2000:550)
    }
    timer=setTimeout(tick,300)
    return ()=>{disposed=true;clearTimeout(timer)}
  },[active,latest?.id,busy,request])
  const send=async body=>{
    const quiet=body.action==="observe"
    if(!quiet)setBusy(true)
    const tag=++seq.current
    try{
      const state=await request({id:latest?.id,...body})
      if(tag!==seq.current)return false
      setError("")
      setData(state)
      if(body.action==="start"){
        selection.current++
        setPast(null);setView("project");setBrowser(settings.browser)
        const preset=workspaceTasks.find(t=>t.prompt===body.goal)
        const walkthrough=isGuidedTour(body.goal)||["publish","visitors","answers","notify","mcp"].includes(preset?.id)
        setTab(settings.browser!=="Manual"&&(state.task.live||walkthrough)?"computer":null)
        const key=body.projectId||"new"
        setDrafts(prev=>prev[key]===body.goal?{...prev,[key]:""}:prev)
        if(compact)input.current?.blur()
      }
      return true
    }catch(err){
      if(tag===seq.current)setError(err.message)
      return false
    }finally{if(!quiet)setBusy(false)}
  }
  function start(goal,projectId){
    if(!goal.trim()||busy||!data)return
    if(!data.remaining){setError("Guided tasks reset at 00:00 UTC.");return}
    const next={action:"start",goal,mode:"public",projectId,live}
    if(active)setConfirm(next)
    else send(next)
  }
  function library(create=false){
    selection.current++
    setView("library");setPast(null);setError("");setTab(null)
    if(create)requestAnimationFrame(()=>{
      input.current?.scrollIntoView({block:"nearest"})
      input.current?.focus()
    })
  }
  async function openRun(id,files=false){
    const tag=++selection.current
    try{
      const history=id===latest?.id?null:await request(null,id)
      if(tag!==selection.current)return
      if(history&&history.task?.mode!=="public")throw Error("Project no longer available.")
      setPast(history)
      setTab(files?"files":null)
      setView("project");setError("")
    }catch(err){if(tag===selection.current)setError(err.message)}
  }
  function close(){
    // Keep the current project and panel mounted while the visitor chats.
    if(!project||past)library()
    else selection.current++
    onClose()
  }
  function back(){
    if(confirm)setConfirm(null)
    else if(view!=="library"||tab)library()
    else close()
  }
  const project=view==="project"?task:null
  const media=project?.doc?.key==="videos"
  // Only choose a default. A tab explicitly picked during inference wins.
  const visual=project?.doc&&(project.doc.guided||!["brief","match","tour"].includes(project.doc.key))
  const autoShow=project&&!past&&browser!=="Manual"&&(browser==="Always"||visual)
  const panel=tab||(autoShow?media?"video":"computer":!project||compact?"chat":"activity")
  const browsing=!project&&(panel==="chat"||panel==="computer")
  function show(next){
    selection.current++
    if(!project&&latest&&next!=="chat")setView("project")
    setTab(next)
  }
  const projectId=project?.projectId||project?.id
  const draftKey=projectId||"new"
  const currentPath=location.startsWith("/work-single/")?"/projects":location.startsWith("/blog-single/")?"/blogs":
    location.startsWith("/videos/")||location==="/intro"?"/videos":location
  const navigation=<nav className={s.portfolioNav} aria-label="Portfolio navigation">
    {portfolio.map(([label,path])=><button key={path} aria-current={currentPath===path?"page":undefined}
      onClick={()=>setVisit({path})}>{label}</button>)}
  </nav>
  const projectTitle=projects.get(projectId)?.at(-1)?.title
  return createPortal(<dialog ref={dialog} className={s.workspace} aria-label="Mr Pot Workspace" aria-modal="true"
    data-workspace={createOnOpen&&!project?"new-task":"workspace"}
    onCancel={e=>{e.preventDefault();back()}} onKeyDown={e=>{
      if(e.key==="Escape"&&e.currentTarget.hasAttribute("data-fallback")){e.preventDefault();back()}
    }}>
    <header className={s.head} inert={confirm?"":undefined}>
      <button className={s.brand} aria-label="Back to chat" title="Back to chat" onClick={close}>
        <MrPotAvatar size="medium" state={active?"working":"idle"}/><strong>Mr Pot</strong>
      </button>
      <IconButton name="Portfolio home" icon={House} onClick={()=>{library();setVisit({path:"/"})}}/>
      {project?<button className={s.return} aria-label="Projects" title="Projects" onClick={()=>library()}><ArrowLeft/><span>Projects</span></button>:
        projects.size>0&&<ProjectHistory projects={projects} openRun={openRun}/>}
      {project&&<strong className={s.crumb}>{projectTitle||task.doc?.title||task.goal}</strong>}
      <div className={s.tools}>
        {active&&(!project||past)&&<button className={s.running} onClick={()=>openRun(latest.id)} title="Current task" aria-label="Current task">
          <LoaderCircle className={latest.status==="running"?s.spin:""}/><span>{names[latest.status]}</span>
        </button>}
        <ExportMenu task={project||null} hasReports={data?.history.some(t=>t.mode==="public"&&t.status==="complete")} onError={setError} report={runner.report}/>
        <Settings settings={settings} change={change}/>
        <button className={s.primary} aria-label="New project" title="New project" onClick={()=>library(true)} disabled={busy||!data}><Plus/><span>New project</span></button>
        <IconButton name="Close workspace" icon={X} onClick={close}/>
      </div>
    </header>
    <main className={s.body} inert={confirm?"":undefined} id="workspace-view" role="tabpanel" aria-labelledby={"workspace-tab-"+panel}>
      {error&&<div role="alert" className={s.warning}>{error}
        {!data&&<button onClick={boot}>Retry</button>}<IconButton name="Dismiss error" icon={X} onClick={()=>setError("")}/>
      </div>}
      {!data&&!error&&<div className={s.empty}><LoaderCircle className={s.spin}/></div>}
      {data&&!project&&!browsing&&<div className={s.empty}>
        {panel==="activity"?<><Activity/>No activity yet</>:<><Files/>No reports yet</>}
        <button className={s.primary} onClick={()=>library(true)}>Start a task</button>
      </div>}
      {data&&<div className={s.portfolio} hidden={!browsing}>
        <WorkspaceFrame visit={visit} onLocation={setLocation} onTask={start} navigation={navigation} visible={visible&&browsing}/>
      </div>}
      {[latest,past?.task].filter(Boolean).map(run=>{
        const group=run.projectId||run.id
        return <WorkspaceProject key={run.id} task={run} runs={projects.get(group)||[]}
          visible={visible&&!!project&&task.id===run.id} compact={compact} send={send} busy={busy} openRun={openRun}
          panel={project===run?panel:"activity"} show={show} blocked={!!confirm} settings={settings} change={change}
          start={goal=>start(goal,group)}/>
      })}
    </main>
    <div className={s.dock} inert={confirm?"":undefined}>
      <TaskInput input={input} live={live} follow={!!projectId} remaining={data?.remaining}
        value={drafts[draftKey]||""} update={value=>setDrafts(prev=>({...prev,[draftKey]:value}))}
        submit={goal=>start(goal,projectId)} disabled={busy||!data?.remaining}/>
    </div>
    <WorkspaceTabs panel={panel} show={show} active={project?!done(project):active} media={media} blocked={!!confirm}/>
    {confirm&&<div className={s.scrim}>
      <div className={s.popup} role="alertdialog" aria-label="Switch tasks">
        <strong>Stop the current task?</strong>
        <p>{latest?.goal}</p>
        <div className={s.actions}>
          <button autoFocus onClick={()=>setConfirm(null)}>Keep task</button>
          <button className={s.primary} disabled={busy} onClick={async()=>{
            setConfirm(null)
            if(!active||await send({action:"stop"}))await send(confirm)
          }}>Stop and switch</button>
        </div>
      </div>
    </div>}
  </dialog>,document.body)
}
