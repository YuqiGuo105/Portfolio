import { workspaceTasks } from '../../components/chat/workspaceTasks.mjs'
import { postSSE } from '../chatStream.mjs'
import { chatFailure, chatRequestError } from '../chatErrors.mjs'

const endpoint='/api/rag/answer/stream'
const stages=new Map([
  ['routing','Routing the question'],['knowledge_retrieval','Searching portfolio sources'],
  ['generating','Writing the answer'],['output_safety','Checking the answer'],
])

// Only catalog prompts go to the same admitted chat endpoint. Never upload
// custom drafts, local documents or transcripts.
export function publicQuestion(task){
  if(task.doc.key==='videos')return null
  const preset=workspaceTasks.find(item=>item.prompt===task.goal)
  return preset?'In Yuqi Guo’s portfolio: '+preset.prompt+' Give a concise plain-text explanation, without taking any actions.':null
}

export async function askMrPot(question,signal,progress,deviceId,request=fetch){
  const seen=new Set()
  let answer='',hasRun=false
  try{
    await postSSE(endpoint,{question,sessionId:crypto.randomUUID(),mode:'FAST',scopeMode:'OWNER_ONLY'},{
      deviceId,signal,timeoutMs:30000,
      fetchImpl:(url,init)=>request(url,{...init,redirect:'error',credentials:'same-origin'}),
      onEvent(event){
        const data=JSON.parse(event.data)
        const stage=data.stage||event.event
        const payload=data.payload||{}
        if(stage==='error'||data.status==='failed')throw chatRequestError(data.payload||data)
        if(stage==='run_metadata')hasRun=/^[a-f0-9-]{36}$/i.test(payload.runId||'')
        if(stages.has(stage)&&!seen.has(stage)){
          seen.add(stage)
          progress(stages.get(stage))
        }
        // Ignore client actions, private trace fields and incomplete deltas.
        if(stage==='answer_final'){
          if(payload.pendingActionId||payload.errorCode||payload.responseType==='CONFIRMATION_REQUIRED')throw Error()
          if(typeof payload.answer==='string')answer=payload.answer.replace(/^\[QA\]\s*/i,'')
            .replace(/\[KEYWORDS_EN\][\s\S]*?(?:\[\/KEYWORDS_EN\]|$)/gi,'').trim().slice(0,4000)
          return false
        }
      },
    })
    signal.throwIfAborted()
    if(!hasRun||!answer)throw Error()
    return {answer}
  }catch(error){
    signal.throwIfAborted()
    return {agentUnavailable:chatFailure(error).code}
  }
}
