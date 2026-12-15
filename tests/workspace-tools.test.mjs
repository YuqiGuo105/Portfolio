import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseSkill } from '../src/lib/workspace/planner.mjs'
import { askMrPot, publicQuestion } from '../src/lib/workspace/mrPot.mjs'
import { readPlan, plannerPrompt, publicGoal } from '../src/lib/workspace/livePlan.mjs'

test('the local model returns scores only; uncertain and malformed plans fall back',()=>{
  const scores=Array(14).fill(.1)
  scores[5]=.65
  assert.equal(chooseSkill(scores),'track-visitor')
  scores[7]=.64
  assert.equal(chooseSkill(scores),null)
  scores[7]=NaN
  assert.equal(chooseSkill(scores),null)
  assert.equal(chooseSkill([{name:'open_url'}]),null)
  assert.equal(chooseSkill(Array(14).fill(.08)),null)
})

test('only approved catalog questions can request a remote answer',()=>{
  assert.equal(publicQuestion({localOnly:true,doc:{key:'tour'},goal:"Show me around Yuqi's portfolio."}),null)
  assert.equal(publicQuestion({doc:{key:'match'},goal:'Compare my private job description with Kafka'}),null)
  assert.equal(publicQuestion({doc:{key:'videos'},goal:'Recommend videos about Kafka and distributed systems.'}),null)
  assert.match(publicQuestion({doc:{key:'tour'},goal:"Show me around Yuqi's portfolio."}),/portfolio/)
})

async function stream(frames,preview=false) {
  const calls=[]
  const events=[
    {stage:'run_metadata',payload:{runId:crypto.randomUUID(),preview}},...frames,
    {stage:'answer_final',payload:{answer:'An answer'}},
  ]
  const response=await askMrPot('test',new AbortController().signal,()=>{},'device',
    async()=>new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')),
    name=>(status,ms)=>calls.push({name,status,ms}))
  return {response,calls}
}
const start={stage:'tool_call_start',payload:{callId:'one',toolName:'search_portfolio',args:'private'}}
const stop={stage:'tool_call_result',payload:{callId:'one',status:'done',latencyMs:23}}
test('deduplicate stream events and exclude parameters, arbitrary tool names and unmatched results',async()=>{
  const result=await stream([stop,start,start,stop,stop,
    {stage:'tool_call_start',payload:{callId:'two',toolName:'https://untrusted.invalid'}}])
  assert.deepEqual(result,{response:{answer:'An answer'},calls:[{name:'search_portfolio',status:'done',ms:23}]})
})
test('a failed or interrupted tool cannot appear successful',async()=>{
  const result=await stream([start,{...stop,payload:{...stop.payload,status:'failed'}},
    {...start,payload:{...start.payload,callId:'two'}}])
  assert.deepEqual(result.calls.map(call=>call.status),['failed','unconfirmed'])
})
test('stand-in chat answers and tool events never count as live',async()=>{
  assert.deepEqual(await stream([start,stop],true),{response:{preview:true},calls:[]})
})

test('free text plans preserve order, deduplicate and only resolve known read-only targets',()=>{
  const actions=readPlan([
    '1. **Project: TalkNest**: Real time chat',
    '2. Article: Unknown title',
    '3. Project: TalkNest',
    '4. Run: anything',
    '5. Article: Kubernetes vs Docker: https://example.invalid/',
    '6. Video: TalkNest',
    '7、 Article：End-to-End Testing：测试说明',
    '8. Diagram: Notification delivery',
    '9. Experience',
  ].join('\n'))
  assert.deepEqual(actions.map(a=>a.tool),['read_project','find_video','read_article','get_project_architecture'])
  assert.equal(actions[1].target,'/videos/talknest')
  assert.deepEqual(readPlan('Open project then send an email.'),[])
})

test('private drafts and arbitrary history are excluded from the live request',()=>{
  for(const goal of ['email jane@example.com','JD: Java','https://test.invalid','简历介绍','x'.repeat(481)]){
    assert.equal(publicGoal(goal),false)
  }
  const q='展示 TalkNest 的演示和相关文章'
  assert.equal(publicGoal(q),true)
  assert.doesNotMatch(plannerPrompt(q,['Project: TalkNest','private transcript']),/private transcript/)
})

async function planStream(events) {
  const metadata={stage:'run_metadata',payload:{runId:crypto.randomUUID()}}
  return askMrPot({goal:'Show me a project'},new AbortController().signal,()=>{},'visitor',async (url,request)=>{
    assert.equal(url,'/api/rag/answer/stream')
    assert.equal(request.headers['X-CW-Device-Id'],'visitor')
    const body=JSON.parse(request.body)
    assert.equal(body.mode,'FAST')
    assert.equal(body.scopeMode,'OWNER_ONLY')
    assert.equal(body.question,plannerPrompt('Show me a project'))
    return new Response([metadata,...events].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''))
  })
}
test('a native guide requires a completed safe run, uses only catalog keys, and ignores free text',async()=>{
  const safe={stage:'safety_check',status:'completed',payload:{verdict:'PASS'}}
  const route={stage:'routing',status:'completed',payload:{route:'WEB_GUIDE'}}
  const guide={stage:'tour_steps',payload:{schemaVersion:2,steps:[
    {targetKey:'home.techBlogs',href:'https://untrusted.invalid'},
    {targetKey:'home.contact'},{targetKey:'home.projects'},{targetKey:'home.techBlogs'},
  ]}}
  const final={stage:'answer_final',payload:{answer:'1. Video: TalkNest'}}
  const reply=await planStream([safe,route,guide,final])
  assert.deepEqual(reply.guide.map(a=>a.target),['/blogs','/projects'])
  assert.ok((await planStream([route,guide,final])).agentUnavailable)
  assert.ok((await planStream([safe,route,guide])).agentUnavailable)
  assert.ok((await planStream([safe,guide,final])).agentUnavailable)
})
test('blocked planning input never reaches chat',async()=>{
  let sent=false
  const result=await askMrPot({goal:'email jane@example.org'},new AbortController().signal,()=>{},'visitor',()=>{
    sent=true
    throw Error()
  })
  assert.ok(result.agentUnavailable)
  assert.equal(sent,false)
})
test('only approved generated answers may become plans; never act on deltas or confirmations',async()=>{
  const ok={stage:'output_safety',status:'completed',payload:{verdict:'PASS'}}
  const final={stage:'answer_final',payload:{answer:'1. Project: TalkNest'}}
  assert.equal((await planStream([ok,final])).answer,final.payload.answer)
  assert.ok((await planStream([final])).agentUnavailable)
  assert.ok((await planStream([ok,{...final,stage:'answer_delta'}])).agentUnavailable)
  assert.ok((await planStream([ok,{...final,payload:{...final.payload,pendingActionId:'no'}}])).agentUnavailable)
})
