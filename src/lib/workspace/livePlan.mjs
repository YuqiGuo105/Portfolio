// The public assistant selects from these capabilities. No command supplied
// by a model is ever used as a URL, selector, executable name or page text.
const menu = [
  ['Profile', 'read_profile', '/'],
  ['Experience', 'read_experience', '/experience'],
  ['Projects', 'list_projects', '/projects'],
  ['Writing', 'list_articles', '/blogs'],
  ...['Open Source Contribution','Subscription & Notification Platform','Content Intelligence Platform',
    'Portfolio Platform','PolyglotBot','TalkNest','Gift Galaxy'].map(title=>['Project: '+title,'read_project',title]),
  ...['GitHub Operations','Kubernetes vs Docker','End-to-End Testing'].map(title=>['Article: '+title,'read_article',title]),
  ...Object.entries({
    Introduction:'yuqi-intro','Portfolio Platform':'platform-walkthrough',TalkNest:'talknest',
    'Open Source Contribution':'open-source','Content Intelligence Platform':'content-intelligence',
    'Subscription & Notification Platform':'notifications','Kubernetes vs Docker':'blog-docker-kubernetes',
    'GitHub Operations':'blog-github-operations','End-to-End Testing':'blog-e2e-testing',
  }).map(([title,id])=>['Video: '+title,'find_video','/videos/'+id]),
  ...Object.entries({
    Publishing:'publish-content','Visitor analytics':'track-visitor','AI answers':'ask-agent',
    'Notification delivery':'send-notification',MCP:'execute-mcp',
  }).map(([title,key])=>['Diagram: '+title,'get_project_architecture',key]),
  ['Research: Project notes','search_project_notes'],
  ['Research: Architecture','search_architecture'],
  ['Skills','compare_skills','match'],
].map(([label,tool,target])=>({label,tool,target}))

export const previewRelay = process.env.NODE_ENV==='development' && process.env.NEXT_PUBLIC_WORKSPACE_AGENT==='true'
export const liveEnabled = process.env.NODE_ENV==='production' || previewRelay
export const planBound = 4
export const publicGoal = goal => typeof goal==='string' && !!goal.trim() && goal.length<=480 &&
  !/https?:|www\.|@|\b(?:password|secret|api[_ -]?key|bearer|private|job description|resume|cv|jd)\b|简历|岗位描述|密码|密钥|私密|(?:\d[ ()+.-]*){9}/i.test(goal)

export function plannerPrompt(goal,previous) {
  const prior=menu.filter(item=>Array.isArray(previous)&&previous.includes(item.label)).map(item=>item.label)
  return [
    "Which public portfolio sources best answer the visitor's question about Yuqi Guo? I need your content recommendations, not a website navigation action. Select the tools for my read-only viewer in order.",
    'Give a numbered list of 1 to '+planBound+' relevant stops. Start each item with exactly one English label from the menu below, followed by a colon and a short reason in the visitor’s language. Keep the labels in English even for Chinese questions.',
    'Use the full label, including its prefix. For a specific topic, select the specific Project: or Article: title, NOT the Projects or Writing directory. For instance, Project: Open Source Contribution covers Kubernetes Java client fixes. Include a Video: only for a demo request. No URLs.',
    'Diagram: opens a workflow; Research: searches text. Skills compares named technologies. If nothing applies, explain briefly without a list.',
    'Menu:',...menu.map(item=>item.label),
    ...(prior.length?['Previous public stops: '+prior.join('; ')]:[]),
    'Visitor question: '+goal,
    'Respond with your reading list using the exact tool labels and your reasons.',
  ].join('\n')
}

// The native WEB_GUIDE branch is a server-owned catalog, not generated
// Markdown. Ignore its href, message, selectors and any unsupported sections.
const guideKeys=new Map([
  ['home.about','Profile'],['home.background','Experience'],
  ['home.projects','Projects'],['home.techBlogs','Writing'],
])
export function nativeStops(steps){
  if(!Array.isArray(steps))return []
  const labels=[...new Set(steps.map(item=>guideKeys.get(item?.targetKey)).filter(Boolean))]
  return labels.slice(0,planBound).map(label=>({...menu.find(item=>item.label===label),reason:''}))
}

const normalize = s => s.replace(/[\x60*_]/g,'').replace(/：/g,':').replace(/\s*:\s*/g,': ').replace(/\s+/g,' ').trim()

export function readPlan(answer) {
  const actions=[]
  if(typeof answer!=='string')return actions
  for(const line of answer.split('\n')){
    const match=normalize(line).match(/^(?:\d+[.)、。]|[-•])\s*(.+)$/)
    if(!match)continue
    const text=match[1]
    const item=menu.find(({label})=>text.toLowerCase().startsWith(label.toLowerCase())&&
      /^(?:$|\s*[:–—-])/.test(text.slice(label.length)))
    if(!item||actions.some(action=>action.label===item.label))continue
    const reason=text.slice(item.label.length).replace(/^[\s:–—-]+/,'').trim()
    if(/https?:|www\.|[<>]/i.test(reason))continue
    actions.push({...item,reason:reason.slice(0,165)})
    if(actions.length===planBound)break
  }
  return actions
}
