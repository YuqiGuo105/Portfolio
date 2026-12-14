import { research } from './agents.mjs'
import { publicQuestion, askMrPot } from './mrPot.mjs'

export const limits={publicDaily:5, seconds:180, idle:60, steps:15, retries:2}
const markdownText=value=>String(value).replace(/\s+/g,' ').replace(/[\\<>[\]*_!#|&\x60]/g,'\\$&')
const terminal=new Set(['complete','stopped','failed'])
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const phaseLabels=['Plan task','Find evidence','Read sources','Verify results','Prepare report']
// No server-side session store. The browser holds a bounded history and
// report ID, separate from chat identity and visitor analytics.
function newSession(){
  return {history:[],current:null,created:Date.now(),reportId:crypto.randomUUID().replaceAll('-','').slice(0,20)}
}

export function sessionReport(s) {
  const runs=s.history.filter(t=>t.mode==='public'&&t.status==='complete'&&t.result).reverse()
  if(!runs.length)return null
  const contents=['# Mr Pot · Session report','', 'Reference: '+s.reportId,
    'Started: '+new Date(s.created).toISOString(),'Completed tasks: '+runs.length,'']
  for(const run of runs){
    contents.push('---','',new Date(run.end).toISOString(),'',
      run.result.markdown.replace(/^(#+) /gm,'#$1 '),'')
  }
  return {name:'mr-pot-session-'+s.reportId+'.md',markdown:contents.join('\n')}
}
// Rank only verified passages against the actual answer. The answer never
// supplies a URL, a browser command or a new claim for the evidence list.
export function focusStep(rows,answer){
  const terms=text=>new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g)||[])
  const query=terms(answer||'')
  let focus=0,best=-1
  rows.forEach((row,i)=>{
    if(row.gap)return
    const score=[...terms(row.label+' '+row.detail)].filter(t=>query.has(t)).length
    if(score>best){best=score;focus=i}
  })
  return focus
}

export function createWorkspace(getChat,{pace=1600,now=Date.now}={}){
  let session=newSession(),last=now(),day='',count=0
  const refresh=()=>{
    const date=new Date(now()).toISOString().slice(0,10)
    if(day!==date){
      day=date
      count=0
      try{
        const budget=JSON.parse(sessionStorage.getItem('mr-pot-workspace-usage'))
        if(budget?.day===day&&Number.isInteger(budget.count))count=Math.max(0,budget.count)
      }catch{ /* In-memory count when session storage is unavailable. */ }
    }
  }
  function view(t){
    if(!t)return null
    const {id,projectId,goal,status,phase,index,start,end,error,doc,result,retries,log,playback}=t
    return {id,projectId,goal,status,mode:'public',phase,index,start,end,error,doc,result,retries,log:log.slice(),playback,
      steps:phaseLabels,elapsed:Math.floor(((end||now())-start)/1000)}
  }
  function state(s,id){
    refresh()
    const current=id?s.history.find(run=>run.id===id):s.current
    return {task:view(current),remaining:Math.max(0,limits.publicDaily-count),
      history:s.history.map(({id,projectId,goal,status,start,doc,result})=>({
        id,projectId,goal,status,mode:'public',start,title:doc?.title,summary:result&&doc?.summary,verified:result?.verified,
      })),limits}
  }
  function event(t,agent,message,extra){
    t.log.push({agent,message,time:now()-t.start,...extra})
  }
  function finish(t,status,error) {
    if(!t||terminal.has(t.status))return
    t.status=status
    t.end=now()
    t.error=error
    t.abort.abort()
    event(t,'Coordinator',error||status)
  }
  function expire(t){
    if(terminal.has(t.status))return
    if(now()-t.start>=limits.seconds*1000 || now()-t.activity>=limits.idle*1000) {
      void finish(t,'stopped','Session timed out.')
    }
  }
  async function ready(t,ms=0) {
    while(true){
      expire(t)
      t.abort.signal.throwIfAborted()
      if(t.status==='running'){
        if(ms<=0)return
        ms-=100
      }
      await wait(100)
    }
  }
  async function execute(t) {
    const signal=t.abort.signal
    await ready(t)
    event(t,'Planner','Choose a read-only workflow')
    t.phase=1
    const doc=research(t.goal)
    await ready(t)
    if(!doc.rows.length||doc.rows.length+4>limits.steps) throw Error('Task exceeds the step limit.')
    t.doc=doc
    for(const {agent,message} of doc.researchers||[])event(t,agent,message)
    event(t,'Research',doc.title+' · '+doc.planner)
    const question=publicQuestion(t)
    const {deviceId,holdsPlace}=getChat()
    // Use the normal chat admission and cost controls, at most one call per
    // preset. Local reading remains available if the queue or agent is down.
    let response
    if(question){
      response=holdsPlace().then(admitted=>{
        signal.throwIfAborted()
        event(t,'Mr Pot',admitted?'Requesting a portfolio answer':'Chat unavailable')
        if(!admitted)return {agentUnavailable:'RATE_LIMITED'}
        return askMrPot(question,signal,message=>{
          if(!signal.aborted)event(t,'Mr Pot',message)
        },deviceId)
      }).catch(()=>({agentUnavailable:'AI_SERVICE_UNAVAILABLE'}))
    }
    await ready(t,250)
    t.phase=2
    for(let i=0;i<doc.rows.length;i++){
      await ready(t)
      t.index=i
      t.observation=null
      const row=doc.rows[i]
      const reader=doc.key==='brief' ? row.service==='Architecture'?'Architecture researcher':'Project researcher'
        : doc.key==='videos'?'Video player':doc.key==='tour'?'Portfolio reader':'Document reader'
      event(t,reader,row.label,{kind:'open',index:i})
      let matched=false
      for(let attempt=0;attempt<=limits.retries;attempt++){
        await ready(t)
        // Only advance after the displayed text is acknowledged by the frame.
        for(let n=0;n<85 && t.observation===null;n++)await ready(t,100)
        matched=t.observation===row.detail
        t.observation=null
        if(matched)break
        if(attempt<limits.retries){
          t.retries++
          event(t,'Verifier','Recheck '+doc.rows[i].label)
        }
      }
      if(!matched)throw Error('Could not confirm the displayed evidence.')
      t.activity=now()
      t.observed.push(doc.rows[i].detail)
      event(t,reader,row.label,{kind:'read',index:i})
      await ready(t,doc.key==='videos'?0:pace)
    }
    t.phase=3
    if(!doc.rows.every((row,i)=>t.observed[i]===row.detail))throw Error('Incomplete evidence.')
    event(t,'Verifier',t.observed.length+' observations checked')
    t.phase=4
    if(response)event(t,'Writer','Preparing the answer')
    const reply=await response
    await ready(t)
    if(reply)event(t,'Mr Pot',reply.answer?'Answer received':'Unavailable · '+reply.agentUnavailable)
    const result={...reply,verified:t.observed.length,focus:focusStep(doc.rows,reply?.answer),
      gaps:[...(doc.missing||[]),...doc.rows.filter(row=>row.gap).map(row=>row.label)]}
    const lines=['# '+doc.title,'',markdownText(t.goal),'',markdownText(doc.summary),'',
      ...(result.answer?['## Mr Pot',markdownText(result.answer),'']:[]),'Source: '+doc.source,'',
      'Focus: '+markdownText(doc.rows[result.focus].label),'',
      ...doc.rows.flatMap((row,i)=>['## '+(i+1)+'. '+markdownText(row.label)+' · '+markdownText(row.service),markdownText(row.detail),...(row.notes||[]).map(markdownText),row.url||'',''])]
    if(result.gaps.length)lines.push('Evidence gaps: '+result.gaps.join(', '))
    if(doc.key==='videos'){
      lines.push('Player: '+(t.playback||'Recommendation only'),'','Related videos:')
      for(const item of doc.suggestions)lines.push('- '+markdownText(item.label))
    }
    lines.push('Verified against displayed documents, not a live production trace.','Run: '+t.id)
    event(t,'Writer','Report assembled')
    await ready(t,350)
    t.result={...result,markdown:lines.join('\n')}
    finish(t,'complete')
  }
  function start(s,goal,projectId){
    refresh()
    if(s.current&&!terminal.has(s.current.status))throw Error('Stop the current task first.')
    if(typeof goal!=='string'||!goal.trim()||goal.length>1600)throw Error('Enter a task of up to 1,600 characters.')
    if(projectId!==undefined&&!s.history.some(t=>t.projectId===projectId))throw Error('Project unavailable in this session.')
    if(/https?:\/\//i.test(goal))throw Error('Only portfolio content is available in this workspace.')
    if(count>=limits.publicDaily)throw Error('Daily task limit reached.')
    count++
    try{sessionStorage.setItem('mr-pot-workspace-usage',JSON.stringify({day,count}))}catch{ /* Memory only. */ }
    const id=crypto.randomUUID()
    const t={id,projectId:projectId??id,goal:goal.trim(),mode:'public',status:'running',start:now(),activity:now(),
      phase:0,index:0,observed:[],retries:0,abort:new AbortController(),log:[]}
    s.current=t
    s.history.unshift(t)
    s.history.length=Math.min(12,s.history.length)
    execute(t).catch(err=>finish(t,'failed',err.message?.slice(0,160)||'Task failed.'))
    return state(s)
  }
  function currentSession(){
    if(now()-last>=30*60*1000){
      finish(session.current,'stopped')
      session=newSession()
    }
    last=now()
    return session
  }
  async function request(input,id){
    const s=currentSession()
    if(!input)return state(s,id)
    if(input.action==='start')return start(s,input.goal,input.projectId)
    const t=s.current
    if(!t||t.id!==input.id||terminal.has(t.status))throw Error('Task is no longer active.')
    expire(t)
    t.abort.signal.throwIfAborted()
    const {action}=input
    if(action==='stop')finish(t,'stopped')
    else if(action==='pause'&&t.status==='running')t.status='paused'
    else if(action==='take'&&t.phase===2&&['paused','running'].includes(t.status))t.status='manual'
    else if(action==='resume'&&['manual','paused'].includes(t.status))t.status='running'
    else if(action==='observe'&&t.status==='running'&&t.phase===2&&input.index===t.index&&typeof input.detail==='string'){
      if(t.doc.rows[t.index].play&&['Playing','Manual play required','Playback unavailable'].includes(input.playback))t.playback=input.playback
      t.observation=input.detail
      return state(s)
    }else throw Error('Control unavailable in this task state.')
    t.activity=now()
    if(action!=='stop')event(t,'User',action)
    return state(s)
  }
  return {request,report:()=>sessionReport(currentSession()),stop:()=>finish(session.current,'stopped')}
}
