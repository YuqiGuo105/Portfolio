import { v4 as uuid } from 'uuid'
import { workspaceTasks } from '../../components/chat/workspaceTasks.mjs'
import { postSSE } from '../chatStream.mjs'
import { chatFailure, chatRequestError } from '../chatErrors.mjs'
import { nativeStops, plannerPrompt, previewRelay, publicGoal } from './livePlan.mjs'

const endpoint='/api/rag/answer/stream'
const stages=new Map([
  ['routing','Routing the question'],['knowledge_retrieval','Searching portfolio sources'],
  ['generating','Writing the answer'],['generation','Writing the answer'],['output_safety','Checking the answer'],
])

// Presets have a fixed workflow. Only send their catalog prompt for commentary.
export function publicQuestion(task){
  if(task.localOnly||task.doc.key==='videos')return null
  const preset=workspaceTasks.find(item=>item.prompt===task.goal)
  return preset?'In Yuqi Guo’s portfolio: '+preset.prompt+' Give a concise plain-text explanation, without taking any actions.':null
}

export async function askMrPot(question,signal,progress,deviceId,request=fetch,onTool=()=>{}){
  const planning=typeof question==='object'
  const seen=new Set()
  const calls=new Map()
  let answer='',hasRun=false,preview=false,approved=false
  let safeInput=false,guideRoute=false,guide=[],finished=false
  try{
    if(planning&&!publicGoal(question.goal))throw Error('Not a public question.')
    // The local preview has a stand-in chat server. Production uses the
    // visitor's existing admitted chat connection, never a shared identity.
    const relay=planning&&previewRelay
    const body=relay?question:{
      question:planning?plannerPrompt(question.goal,question.previous):question,
      sessionId:uuid(),mode:'FAST',scopeMode:'OWNER_ONLY',
    }
    await postSSE(relay?'/api/workspace/plan':endpoint,body,{
      deviceId:relay?null:deviceId,signal,timeoutMs:planning?36000:30000,
      fetchImpl:(url,init)=>request(url,{...init,redirect:'error',credentials:'same-origin'}),
      onEvent(event){
        const data=JSON.parse(event.data)
        const stage=data.stage||event.event
        const payload=data.payload||{}
        if(planning){
          if(stage==='safety_check'&&data.status==='completed')safeInput=payload.verdict==='PASS'
          if(stage==='routing'&&data.status==='completed')guideRoute=payload.route==='WEB_GUIDE'
          if(stage==='tour_steps'&&guideRoute&&payload.schemaVersion===2)guide=nativeStops(payload.steps)
          if(stage==='output_safety'&&data.status==='completed')approved=payload.verdict==='PASS'
          if(payload.verdict==='BLOCK'||payload.requiresConfirmation||payload.pendingActionId)throw Error()
        }
        if(stage==='run_metadata'){
          hasRun=/^[a-f0-9-]{36}$/i.test(payload.runId||'')
          preview=payload.preview===true
          if(preview)return false
        }
        if(stage==='tool_call_start'||stage==='tool_call_result'){
          const {callId,toolName,status,latencyMs}=payload
          if(!hasRun||preview||typeof callId!=='string'||!callId||callId.length>128)return
          if(stage==='tool_call_start'&&!calls.has(callId)&&calls.size<6&&
            typeof toolName==='string'&&/^[a-zA-Z][\w.-]{0,63}$/.test(toolName)){
            calls.set(callId,onTool(toolName))
          }else if(stage==='tool_call_result'&&calls.get(callId)){
            const state=status||data.status||''
            const outcome=/fail|error|denied|cancel|timeout/i.test(state)?'failed':
              /^(done|completed|ok|success|succeeded)$/i.test(state)?'done':'unconfirmed'
            calls.get(callId)(outcome,Number.isFinite(latencyMs)&&latencyMs>=0?latencyMs:undefined)
            calls.set(callId,null)
          }
          return
        }
        if(stage==='error'||data.status==='failed')throw chatRequestError(data.payload||data)
        if(preview)return
        if(stages.has(stage)&&!seen.has(stage)){
          seen.add(stage)
          progress(stages.get(stage))
        }
        // Ignore client actions, private trace fields and incomplete deltas.
        if(stage==='answer_final'){
          if(payload.pendingActionId||payload.errorCode||payload.responseType==='CONFIRMATION_REQUIRED')throw Error()
          finished=true
          if(typeof payload.answer==='string')answer=payload.answer.replace(/^\[QA\]\s*/i,'')
            .replace(/\[KEYWORDS_EN\][\s\S]*?(?:\[\/KEYWORDS_EN\]|$)/gi,'').trim().slice(0,4000)
          return false
        }
      },
    })
    signal.throwIfAborted()
    if(preview)return {preview:true}
    if(planning&&guideRoute){
      if(!hasRun||!finished||!safeInput||!guide.length)throw Error()
      return {guide}
    }
    if(!hasRun||!answer||(planning&&!approved))throw Error()
    return {answer}
  }catch(error){
    signal.throwIfAborted()
    return {agentUnavailable:chatFailure(error).code}
  }finally{
    for(const close of calls.values())close?.('unconfirmed')
  }
}
