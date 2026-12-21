import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { portfolioPage } from "../../lib/workspace/portfolio.mjs"
import { renderReader } from "../../lib/workspace/reader.mjs"
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Globe2, RotateCw, Maximize2, Minimize2, Play, MousePointer2 } from "lucide-react"
import s from "./Workspace.module.css"
import {workspaceTasks} from "./workspaceTasks.mjs"
import {guideReader} from "./guideReader.mjs"

function destination(task, index) {
  const path=task?.doc?.rows[index]?.path
  return path || (task?.doc ? "step:"+index : "/")
}

export function readerDocument(path,doc){
  const [,index,inner]=path.split(":")
  const nested=doc?.rows[index]?.document
  const html=!path.startsWith("step:")?portfolioPage(path,!!doc?.guided):
    nested?renderReader(nested,Number(inner||0),inner===undefined):renderReader(doc,Number(index))
  return html.replace("<head>",`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'">`)
}

export function IconButton({name,icon:Icon,...props}) {
  return <button type="button" aria-label={name} title={name} {...props}><Icon/></button>
}

// Keep navigation in the workspace, never in the host's Next router or browser history.
export default function WorkspaceFrame({task,send,visit,onLocation,onTask,navigation,focus,toggleFocus,visible,media}) {
  const frame=useRef(null)
  const launch=useRef(null)
  launch.current=onTask
  const pointer=useRef(null)
  const guidedRevision=useRef(-1)
  const [loadedRevision,setLoadedRevision]=useState(-1)
  const introRequested=useRef(false)
  const [blocked,setBlocked]=useState(null)
  const run=task?.status==="running"&&task.phase===2
  const tour=!!task?.doc?.guided
  const presenting=visible&&run&&task.doc.key!=="videos"
  const expected=destination(task,task?.index)
  // New task already starts at home. Don't replace the iframe while its first document loads.
  const handledVisit=useRef(visit?.path===expected?visit:null)
  const agent=task?.log.find(e=>e.kind==="open"&&e.index===task.index)?.agent
  const [nav,setNav]=useState(()=>({
    pages:[{path:destination(task,task?.index),top:0}],cursor:0,revision:0,
  }))
  const current=nav.pages[nav.cursor]
  const path=current.path
  const reads=task?.log.filter(e=>e.kind==="read")||[]
  const selected=reads.findIndex(e=>destination(task,e.index)===path)
  const reviewing=!!task?.result&&selected!==-1&&task.doc.key!=="videos"
  const step=path.startsWith("step:")?Number(path.split(":")[1]):null
  const src=useMemo(()=>readerDocument(path,task?.doc),[path,task?.doc])
  const label=step===null?"yuqi.site"+(path==="/"?"":path):task.doc.rows[step].document?.title||task.doc.title+" / "+(step+1)
  const playManually=()=>{
    const video=frame.current?.contentDocument?.querySelector("video")
    if(!video)return
    video.play().then(()=>setBlocked(null),()=>setBlocked(nav.revision))
  }
  const move=useCallback((target,delta=0)=>{
    const top=frame.current?.contentDocument?.documentElement?.scrollTop||0
    setNav(prev=>{
      const currentPage=prev.pages[prev.cursor]
      const page={...currentPage,top:target==="/"&&currentPage.path==="/"?0:top}
      let {pages,cursor,revision}=prev
      pages=pages.slice()
      pages[cursor]=page
      if(target&&pages[cursor].path!==target){
        pages=[...pages.slice(Math.max(0,cursor-39),cursor+1),{path:target,top:0}]
        cursor=pages.length-1
      }else if(delta)cursor=Math.max(0,Math.min(pages.length-1,cursor+delta))
      return {pages,cursor,revision:revision+1}
    })
  },[])
  useEffect(()=>{onLocation?.(path)},[path,onLocation])
  useEffect(()=>{
    if(visit&&visit!==handledVisit.current)move(visit.path)
    handledVisit.current=visit
  },[visit,move])
  useEffect(()=>{
    if(run&&expected!==path)move(expected)
  },[run,expected,path,move])
  const showing=useRef(visible)
  showing.current=visible
  useEffect(()=>{
    if(!visible)frame.current?.contentDocument?.querySelectorAll("video").forEach(v=>v.pause())
  },[visible])
  const guiding=run&&expected===path&&loadedRevision===nav.revision
  const playRequested=!!task?.doc?.rows[task.index]?.play
  const request=useRef(send)
  request.current=send
  const presentingRef=useRef(presenting)
  presentingRef.current=presenting
  useEffect(()=>{
    const doc=frame.current?.contentDocument
    if(!visible||presenting||(!guiding&&!reviewing)||loadedRevision!==nav.revision||doc?.URL!=="about:srcdoc")return
    // Keep the last article where the tour left it when the report arrives.
    if(reviewing&&guidedRevision.current===nav.revision)return
    const evidence=doc.getElementById("evidence")
    if(!evidence)return
    const video=doc.querySelector("video")
    const target=playRequested&&video?video:evidence
    const marker=pointer.current
    const position=()=>{
      if(!marker)return
      const rect=target.getBoundingClientRect()
      marker.style.left=Math.max(6,Math.min(rect.right-70,doc.documentElement.clientWidth-marker.offsetWidth-12))+"px"
      marker.style.top=Math.max(0,Math.min(rect.bottom+3,doc.documentElement.clientHeight-marker.offsetHeight-8))+"px"
    }
    const resize=new ResizeObserver(position)
    if(target===evidence){
      evidence.classList.add("guiding")
      evidence.scrollIntoView({block:step===null?"center":"nearest"})
      resize.observe(doc.documentElement)
      position()
    }
    return ()=>{
      evidence.classList.remove("guiding")
      resize.disconnect()
    }
  },[visible,presenting,guiding,reviewing,src,task?.index,step,playRequested,loadedRevision,nav.revision,tour])
  // A visible tour waits for the walkthrough. Other tabs keep the existing
  // background reader and never force a jump back to Computer.
  const nextPath=task?.doc.rows[task.index+1]?.path
  useEffect(()=>{
    const doc=frame.current?.contentDocument
    if(!guiding||doc?.URL!=="about:srcdoc")return
    const evidence=doc.getElementById("evidence")
    if(!evidence)return
    let cancelled=false
    const video=doc.querySelector("video")
    async function observe(){
      let playback
      if(video&&playRequested&&!showing.current){
        playback="Manual play required"
        setBlocked(nav.revision)
      }else if(video&&playRequested){
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
        if(cancelled||frame.current?.contentDocument!==doc)return
        video.scrollIntoView({block:"center"})
        video.muted=true
        video.defaultMuted=true
        video.playsInline=true
        video.preload="auto"
        try{
          // WebKit can require a fresh gesture in the newly navigated document.
          // Never retry a policy denial without an explicit user click.
          if(video.readyState<2)video.load()
          if(cancelled||frame.current?.contentDocument!==doc)return
          if(showing.current)await Promise.race([video.play(),new Promise((_,reject)=>setTimeout(reject,2300))])
          else setBlocked(nav.revision)
        }catch{
          if(!cancelled&&!video.error&&video.paused&&frame.current?.contentDocument===doc)setBlocked(nav.revision)
        }
        playback=video.error?"Playback unavailable":video.paused?"Manual play required":"Playing"
        if(cancelled||frame.current?.contentDocument!==doc)return
      }
      // A missed acknowledgement is retried when the runner advances its retry counter.
      await request.current({action:"observe",index:task.index,detail:evidence.textContent,playback}).catch(()=>{})
    }
    if(presenting&&pointer.current){
      guidedRevision.current=nav.revision
      return guideReader({evidence,marker:pointer.current,nextPath,observe,tour,
        take:()=>request.current({action:"take"})})
    }
    observe()
    return ()=>{cancelled=true}
  },[guiding,presenting,nextPath,src,nav.revision,task?.index,task?.retries,step,playRequested,tour])
  const observer=useRef(null)
  useEffect(()=>()=>observer.current?.disconnect(),[])
  function loaded(event){
    if(event.currentTarget!==frame.current)return
    const doc=frame.current?.contentDocument
    if(doc?.URL!=="about:srcdoc"||!doc.body||!doc.defaultView)return
    setLoadedRevision(nav.revision)
    const video=doc.querySelector("video")
    if(showing.current&&introRequested.current&&path==="/intro"&&video){
      video.muted=true
      video.play().catch(()=>{if(frame.current?.contentDocument===doc)setBlocked(nav.revision)})
    }
    introRequested.current=false
    const more=doc.querySelector("details[data-tasks]")
    if(more)more.open=!!current.more
    // In a script-disabled sandbox WebKit also blocks DOM click listeners
    // registered by the parent. Observe native disclosure state instead.
    observer.current?.disconnect()
    observer.current=new MutationObserver(records=>{
      if(frame.current?.contentDocument!==doc)return
      for(const {target} of records){
        if(target===more){current.more=more.open;continue}
        if(!target.open||!target.classList.contains("trigger"))continue
        target.open=false
        const data=target.firstElementChild.dataset
        if(data.task&&path==="/"){
          const choice=workspaceTasks.find(item=>item.id===data.task)
          if(choice)launch.current(choice.prompt)
        }else if(data.path||data.step!==undefined){
          if(!data.path&&task?.live&&!task.doc.rows[step]?.document&&!task.doc.rows[Number(data.step)]?.detail)continue
          const target=data.path||(task?.doc.rows[step]?.document?"step:"+step+":"+data.step:destination(task,Number(data.step)))
          introRequested.current=data.path==="/intro"
          if(presentingRef.current){
            request.current({action:"take"}).then(taken=>{if(taken)move(target)})
          }else move(target)
        }
      }
    })
    observer.current.observe(doc.body,{subtree:true,attributeFilter:["open"]})
    doc.defaultView.scrollTo(0,current.top)
  }
  return <>
    <div className={s.toolbar} data-home={!!navigation&&nav.pages.length===1}>
      {(!navigation||nav.pages.length>1)&&<>
        <IconButton name="Back" icon={ArrowLeft} disabled={run||!nav.cursor} onClick={()=>move(null,-1)}/>
        <IconButton name="Forward" icon={ArrowRight} disabled={run||nav.cursor===nav.pages.length-1} onClick={()=>move(null,1)}/>
      </>}
      {navigation||
        <><div className={s.address}><Globe2/><span title={label}>{label}</span>
          <IconButton name="Reload" icon={RotateCw} disabled={run} onClick={()=>move(null)}/>
        </div>
        <IconButton className={s.expand} name={focus?"Exit focus":"Focus computer"} icon={focus?Minimize2:Maximize2} onClick={toggleFocus}/></>}
    </div>
    {task&&task.doc.key!=="videos"&&(!tour||task.result)&&<div className={s.trace}>
      {task.result?<><IconButton name="Previous action" icon={ChevronLeft} disabled={selected<=0}
          onClick={()=>move(destination(task,reads[selected-1].index))}/>
        <select aria-label="Recorded actions" value={selected} onChange={e=>move(destination(task,reads[Number(e.target.value)].index))}>
          {selected===-1&&<option value="-1" disabled>Review actions</option>}
          {reads.map((e,i)=><option key={e.index} value={i}>{i+1}/{reads.length} · {e.agent} · {e.message}</option>)}
        </select>
        <IconButton name="Next action" icon={ChevronRight} disabled={selected>=reads.length-1}
          onClick={()=>move(destination(task,reads[selected+1].index))}/></>:
        <><strong>{task.phase===2&&agent?agent:task.steps[task.phase]}</strong>
          <span>{task.phase===2?task.index+1+"/"+task.doc.rows.length+" · "+task.doc.rows[task.index].label:task.log.at(-1)?.message}</span></>}
    </div>}
    <div className={s.canvas}>
      {/* Only bundled, script-free public content. No page router or tracking scripts. */}
      <iframe ref={frame} key={nav.revision} className={s.reader} title={navigation?"Portfolio reader":media?"Video reader":"Computer reader"}
        referrerPolicy="no-referrer" allow="autoplay; fullscreen" sandbox="allow-same-origin" srcDoc={src} onLoad={loaded}
        tabIndex={0}/>
      {guiding&&task.doc.key!=="videos"&&<div key={"cursor-"+task.index} ref={pointer} className={s.pointer}
        hidden data-tour={tour||undefined} data-guiding="" aria-hidden="true">
        <MousePointer2 size={20} fill="currentColor"/><span>{tour?"Mr Pot":agent}</span>
      </div>}
    </div>
    {tour&&!task.result&&<div className={s.tourCaption} role="status">
      <strong>{task.index+1} / {task.doc.rows.length}</strong>
      <span>
        {task.live&&task.phase===2&&task.plan[task.index].reason&&<span className={s.actionName}>{task.plan[task.index].label}</span>}
        <span className={s.reason}>{task.status==="manual"?"You have control":task.phase===2?task.doc.rows[task.index].caption:task.error||task.steps[task.phase]}</span>
      </span>
    </div>}
    {blocked===nav.revision&&<button className={s.playNow} onClick={playManually}>
      <Play/>Play video
    </button>}
  </>
}
