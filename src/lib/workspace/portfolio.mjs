import catalog from './public-portfolio.json'
import css from './portfolio.css?private-docs-text'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { ArrowUpRight, ArrowRight, ArrowLeft, Play, FileText, Layers, ChevronDown, FileSearch, BookOpen } from 'lucide-react'
import { isGuidedTour, workspaceTasks } from '../../components/chat/workspaceTasks.mjs'

// Only the local, public MCP export is read. No production page, site JS,
// visitor identifiers, third-party embeds or signed assets enter this reader.
const { experience, projects, articles } = catalog
const pathOf = item => new URL(item.url).pathname
const previews = new Map([
  ['Portfolio Platform','platform-walkthrough'],['TalkNest','talknest'],
  ['Open Source Contribution','open-source'],['Subscription & Notification Platform','notifications'],
  ['Content Intelligence Platform','content-intelligence'],
  [articles[0].title,'blog-github-operations'],[articles[1].title,'blog-docker-kubernetes'],[articles[2].title,'blog-e2e-testing'],
])
const byTitle = name => projects.find(p=>p.title===name)
const featured = ['Portfolio Platform','Content Intelligence Platform','Open Source Contribution'].map(byTitle)
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon = (component,size=16) => renderToStaticMarkup(React.createElement(component,{size,'aria-hidden':true,strokeWidth:1.8}))
const link = (path,label,cls='') => '<details class="trigger"><summary role="link" data-path="'+esc(path)+'" class="'+cls+'">'+label+'</summary></details>'
const pages = new Map()
const page = (path,label,detail,body) => pages.set(path,{path,label,detail,body})
const intro = 'Software engineer focused on backend infrastructure, distributed systems and AI.'
const job = 'On the Margins team in Global Banking and Markets, Yuqi builds backend services for margin calculations using Spring Boot, REST APIs and microservices.'
const summary = text => '<p id="evidence">'+esc(text)+'</p>'
const thumbnail = item => {
  const demo = previews.get(item.title)
  return demo?'<img loading="lazy" src="/demos/'+demo+'.webp" width="320" height="180" alt="">':icon(Layers,28)
}
const cards = items => '<div class="cards">'+items.map(item=>link(pathOf(item),
  '<div class="cover">'+thumbnail(item)+'</div><strong>'+esc(item.title)+icon(ArrowUpRight)+'</strong><small>'+
  esc(item.tags.slice(0,3).join(' · '))+'</small>','project')).join('')+'</div>'
const video = name => '<video controls playsinline preload="none" poster="/demos/'+name+'.webp" src="/demos/'+name+'.mp4">'+
  (name==='yuqi-intro'?'<track kind="captions" src="/demos/yuqi-intro.vtt" srclang="en" label="English">':'')+'</video>'
const clips = [
  {name:'yuqi-intro',title:'Yuqi Guo · Introduction',summary:'A 60-second introduction to Yuqi and the platform.',tags:['intro','60','introduction','介绍','自我介绍','个人','六十秒']},
  ...[...featured,...projects.filter(p=>!featured.includes(p)),...articles].filter(p=>previews.has(p.title))
    .map(item=>({...item,name:previews.get(item.title)})),
]
const keywords={
  'platform-walkthrough':['卡夫卡','架构','分布式','architecture','kafka','微服务','portfolio'],
  'content-intelligence':['搜索','检索','search','rag','opensearch','推荐系统'],
  'open-source':['开源','contributions','pull request'],
  notifications:['通知','订阅','邮件','email','notifications'],talknest:['聊天','chat','实时'],
  'blog-docker-kubernetes':['容器','k8s','编排'], 'blog-github-operations':['版本控制','发布','git'],
  'blog-e2e-testing':['测试','自动化','test'],
}
function rankClips(goal,exclude){
  const query=goal.toLowerCase()
  return clips.filter(c=>c!==exclude).map(c=>{
    const count=terms=>terms.filter(t=>query.includes(t.toLowerCase())).length
    const score=count(keywords[c.name]||[])*5+count(c.tags)*2+
      count(c.title.split(/[^a-z0-9]+/i).filter(t=>t.length>=4&&!/^(and|with|platform|practice)$/i.test(t)))*3
    return {clip:c,score}
  }).sort((a,b)=>b.score-a.score).map(result=>result.clip)
}
const watchPath=c=>'/videos/'+c.name
const clipList=items=>'<div class="cards">'+items.map(c=>link(watchPath(c),
  '<div class="cover"><img loading="lazy" src="/demos/'+c.name+'.webp" alt="" width="320" height="180"></div><strong>'+esc(c.title)+icon(Play)+'</strong><small>'+esc(c.tags.slice(0,2).join(' · '))+'</small>','project')).join('')+'</div>'
page('/videos','Videos','Project demos and engineering videos.',()=>'<h1>Videos</h1><br>'+clipList(clips))
for(const clip of clips){
  const related=rankClips(clip.tags.join(' '),clip).slice(0,3)
  page(watchPath(clip),clip.title,clip.summary,()=>link('/videos',icon(ArrowLeft)+' Videos','back')+
    '<h2>'+esc(clip.title)+'</h2>'+video(clip.name)+summary(clip.summary)+
    (clip.url?link(pathOf(clip),'Read more '+icon(ArrowRight),'back'):'')+
    '<div class="section"><h2>Up next</h2></div>'+clipList(related))
}
export const requestsVideo = goal => /\b(?:videos?|play|watch|clips?|demos?|film)\b|视频|短片|播放|放一下|宣传片/i.test(goal)
export function requestsPlayback(goal){
  return requestsVideo(goal)&&/\b(?:play|watch|start)\b|播放|放一下|放个|看一下|我想看/i.test(goal)&&
    !/推荐|不要|别放|不播放|recommend|do not|don't|without|not play|suggest/i.test(goal)
}
export function videoTask(goal){
  if(!requestsVideo(goal))return null
  const play=requestsPlayback(goal)
  const ranked=rankClips(goal)
  const selected=ranked[0]
  return {key:'videos',title:play?'Video playback':'Video recommendations',planner:'Local video catalog',
    source:'https://www.yuqi.site/',summary:selected.title,
    rows:[{label:selected.title,service:'Videos',detail:selected.summary,path:watchPath(selected),play}],
    suggestions:ranked.slice(1,4).map(c=>({label:c.title,path:watchPath(c)}))}
}
const writing = () => articles.map(item=>link(pathOf(item),icon(FileText,20)+'<span>'+esc(item.title)+'</span>'+icon(ArrowRight),'story')).join('')
const artwork = {
  tour:'<img src="/assets/images/profile-640.webp" alt="">',
  research:icon(BookOpen,22)+icon(FileSearch,24),
  videos:'<img src="/demos/platform-walkthrough.webp" alt="">',
}
function taskButton({id,label,icon:glyph,subtitle}){
  const preview=subtitle?'<span class="art '+id+'" aria-hidden="true">'+artwork[id]+'<i>'+icon(glyph,17)+'</i></span>':icon(glyph,18)
  return '<details class="trigger"><summary role="button" data-task="'+id+'" aria-label="'+esc(label)+'">'+preview+
    '<span class="task-copy"><strong>'+esc(label)+'</strong>'+(subtitle?'<small>'+esc(subtitle)+'</small>':'')+'</span>'+icon(ArrowUpRight)+'</summary></details>'
}
const taskShelf='<section class="tasks" aria-labelledby="agent-tasks">'+
  '<h2 id="agent-tasks">Agent tasks</h2><div class="task-grid">'+workspaceTasks.filter(t=>t.subtitle).map(taskButton).join('')+'</div>'+
  '<details data-tasks><summary><span>All '+workspaceTasks.length+' tasks</span><span>Show less</span>'+icon(ChevronDown)+'</summary>'+
  '<div class="task-grid">'+workspaceTasks.filter(t=>!t.subtitle).map(taskButton).join('')+'</div></details></section>'
page('/','Yuqi Guo',intro,guided=>'<section class="hero"><div><div class="kicker">Software engineer</div><h1>Yuqi Guo</h1>'+
  summary(intro)+link('/intro',icon(Play,17)+' Watch the 60-second intro','play')+
  '</div><img class="portrait" src="/assets/images/profile-640.webp" alt="Yuqi Guo" width="320" height="480"></section>'+
  (guided?'':taskShelf)+'<div class="section"><h2>Selected projects</h2>'+link('/projects','All projects '+icon(ArrowRight))+'</div>'+cards(featured)+
  (guided?'<div class="section"><h2>Experience</h2>'+link('/experience','Work history '+icon(ArrowRight))+'</div>'+
    '<p>'+esc(experience[0].title)+' · '+esc(experience[0].company)+'</p>':'')+
  '<div class="section"><h2>Writing</h2></div>'+writing())
page('/intro','Introduction',clips[0].summary,pages.get(watchPath(clips[0])).body)
page('/experience','Experience',job,()=>'<h1>Experience</h1>'+experience.map((role,i)=>
  '<section class="role"><small>'+esc(role.period)+'</small><h2>'+esc(role.company)+'</h2><strong>'+esc(role.title)+'</strong>'+
  (i===0?summary(job):'')+'</section>').join('')+'<h2>Education</h2><p>MS in Computer Science, Syracuse University<br>BS in Information and Computing Science, University of Liverpool</p>'+
  link('/projects','View projects '+icon(ArrowRight),'back'))
const listIntro = 'Projects in distributed systems, AI, open source and application development.'
page('/projects','Projects',listIntro,()=>'<h1>Projects</h1>'+summary(listIntro)+cards([...new Set([...featured,...projects])]))
const blogIntro = 'Engineering articles on testing, software delivery and containers.'
page('/blogs','Writing',blogIntro,()=>'<h1>Writing</h1>'+summary(blogIntro)+writing())

const markdown = body => renderToStaticMarkup(React.createElement(Markdown,{
  remarkPlugins:[gfm],skipHtml:true,disallowedElements:['img','a','input'],unwrapDisallowed:true,
},body))
for(const item of [...projects,...articles]){
  const project = projects.includes(item)
  const media = previews.get(item.title)
  page(pathOf(item),item.title,item.summary,()=>link(project?'/projects':'/blogs',icon(ArrowLeft)+(project?'Projects':'Writing'),'back')+
    '<h1>'+esc(item.title)+'</h1>'+summary(item.summary)+(media?video(media):'')+
    '<article>'+markdown(item.body)+'</article>')
}

export function portfolioPage(path,guided=false){
  const data=pages.get(path)
  if(!data)return null
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+
    esc(data.label)+' · Yuqi Guo</title><style>'+css+'</style></head><body><main>'+data.body(guided)+'</main></body></html>'
}

export function readPublicStop({tool,target}){
  let path=target
  if(tool==='read_project'||tool==='read_article'){
    const record=tool==='read_project'?byTitle(target):articles.find(item=>item.title.replace(' (E2E)','').startsWith(target))
    if(!record)throw Error('The selected item is not in this portfolio.')
    path=pathOf(record)
  }
  const page=pages.get(path)
  if(!page)throw Error('That public page is unavailable.')
  return {path,label:page.label,detail:page.detail,url:'https://www.yuqi.site'+path,
    service:tool==='find_video'?'Video':tool==='read_article'?'Writing':tool==='read_project'?'Project':'Portfolio'}
}

// Captions accompany the same documents used for free browsing. The verifier
// still checks the original evidence, never the narration or model output.
const stops = new Map([
  ['/','Meet Yuqi, a backend engineer working on distributed systems and AI.'],
  ['/experience','At Goldman Sachs, Yuqi builds services for margin calculations.'],
  ['/projects','Let’s open Portfolio Platform to see how the site works.'],
  [pathOf(featured[0]),'Kafka carries publishing events to services like search and notifications.'],
  [pathOf(featured[2]),'Three merged fixes span Spring AI Alibaba, LangExtract and the Kubernetes Java client.'],
  ['/blogs','Next, a closer look at containers and orchestration.'],
  [pathOf(articles[1]),'Docker packages applications. Kubernetes coordinates them across machines.'],
])

// Free navigation is independent of a run. A guided task opens the same
// pages, checking their displayed evidence rather than a separate slide deck.
export function portfolioTour(goal){
  if(isGuidedTour(goal)){
    const rows=Array.from(stops,([path,caption])=>{
      const {label,detail}=pages.get(path)
      return {label,detail,path,caption,service:'Portfolio',url:'https://www.yuqi.site'+path}
    })
    return {key:'tour',guided:true,title:'Portfolio tour',summary:'Experience, projects, open source and writing.',
      source:'https://www.yuqi.site/',planner:'Guided browsing',rows}
  }
  const paths = new Set()
  const overview = /portfolio tour|show me around|guided tour|introduce|who is yuqi|带我逛|介绍一下|导览/i.test(goal)
  if(overview)paths.add('/')
  if(overview||/goldman|experience|work history|education|employer|工作经历|工作经验|高盛|教育背景/i.test(goal))paths.add('/experience')
  if(overview||/\bprojects?\b|项目/i.test(goal)&&!/compare|fit|match|对比|匹配|研究|发布|架构/i.test(goal))paths.add('/projects')
  if(overview||/distributed systems|portfolio platform|分布式系统/i.test(goal))paths.add(pathOf(featured[0]))
  if(overview||/open[ -]source|开源/i.test(goal))paths.add(pathOf(featured[2]))
  if(/blogs?|articles?|writing|文章|博客/i.test(goal)&&!/publish|发布/i.test(goal))paths.add('/blogs')
  for(const item of [...projects,...articles]){
    if(goal.toLowerCase().includes(item.title.toLowerCase())||item.tags.some(tag=>tag.length>=3&&
      goal.toLowerCase().includes(tag.toLowerCase())&&paths.has(projects.includes(item)?'/projects':'/blogs')))paths.add(pathOf(item))
  }
  if(paths.size===1&&paths.has('/projects'))featured.forEach(item=>paths.add(pathOf(item)))
  if(paths.size===1&&paths.has('/blogs'))articles.forEach(item=>paths.add(pathOf(item)))
  if(!paths.size)return null
  const rows=[...paths].slice(0,8).map(path=>{
    const {label,detail}=pages.get(path)
    return {label,detail,path,service:'Portfolio',url:'https://www.yuqi.site'+path}
  })
  return {key:'tour',title:'Portfolio tour',summary:rows.map(r=>r.label).join(' · '),source:'https://www.yuqi.site/',planner:'Guided browsing',rows}
}
