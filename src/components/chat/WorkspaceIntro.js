import { useState } from "react"
import { Play, Maximize2, Monitor, ArrowUpRight } from "lucide-react"
import { LOCAL_INTRO } from "../../lib/media/demoCatalog.mjs"
import HeroIntro from "../media/HeroIntro"
import s from "./Workspace.module.css"

// The preview uses the same player as the homepage. Never take a media URL
// from a prompt, a model answer or a pasted link.
export default function WorkspaceIntro({question,openComputer}){
  const [open,setOpen]=useState(false)
  const intro=question===undefined||/\b(?:intro(?:duce)? (?:him|yuqi)|who is yuqi|about yuqi|(?:watch|play|show).*intro)\b|介绍(?:一下)?\s*(?:他|yuqi|郭)|自我介绍|介绍视频/i.test(question)
  const path=!question?null:/video|视频/i.test(question)?"/videos":
    /writing|\b(?:blogs?|articles?)\b|文章|博客/i.test(question)?"/blogs":
    /projects?|portfolio|architecture|kafka|open source|项目|作品集|架构|开源/i.test(question)?"/projects":
    intro||/goldman|experience|education|工作经历|高盛|教育背景/i.test(question)?"/experience":null
  return <>
    {intro&&!/不要|不用|别放|without|don't|do not|no video/i.test(question)&&<button type="button" className={s.introLink} onClick={()=>setOpen(true)} aria-haspopup="dialog">
      <span style={{backgroundImage:"url("+LOCAL_INTRO.poster+")"}}><Play size={13} fill="currentColor"/></span>
      Watch the {LOCAL_INTRO.seconds}-second intro
      <Maximize2 size={15} aria-hidden="true"/>
    </button>}
    {path&&openComputer&&<button type="button" className={s.computerLink} onClick={()=>openComputer(path)}>
      <Monitor size={16}/>Explore in Computer<ArrowUpRight size={14}/>
    </button>}
    {open&&<HeroIntro intro={LOCAL_INTRO} onClose={()=>setOpen(false)}/>}
  </>
}
