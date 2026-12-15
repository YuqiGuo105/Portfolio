// The worker can only return scores. Tool names, arguments and destinations
// are chosen here, never evaluated from generated text or page content.
const skills = [
  ['tour', "Guided tour around Yuqi's portfolio, work experience, Goldman Sachs, open source projects and writing."],
  ['brief', 'Research Kafka retries, deduplication and delivery across multiple sources, project notes and system architecture.'],
  ['videos', 'Find, recommend or play a demo video of a distributed system.'],
  ['publish-content', 'Publish a post through the outbox Kafka pipeline to search and notifications.'],
  ['match', 'Compare job requirements and skills like Java, Kafka, Spring Boot and Spark against project experience.'],
  ['track-visitor', 'Trace website visitor analytics, page views, tracking and data aggregation.'],
  ['ask-agent', 'How does the AI agent retrieve evidence and generate an answer with RAG?'],
  ['send-notification', 'Trace notification delivery, email and alerts.'],
  ['execute-mcp', 'Walk through an MCP tool call, gateway and execution.'],
  ['tour', 'Browse the projects, articles, education and career timeline.'],
  ['brief', 'Check several documents and compare engineering evidence from different sources.'],
  ['videos', 'Watch a recording or a walkthrough clip.'],
  ['publish-content', 'How does a new blog post or article get indexed in OpenSearch?'],
  ['tour', 'Find articles about Kubernetes and Docker in the blog.'],
]

export function chooseSkill(scores) {
  if (!Array.isArray(scores) || scores.length!==skills.length ||
    scores.some(v=>!Number.isFinite(v)||Math.abs(v)>1.001)) return null
  const ranked = skills.map(([key],i)=>({key, score:scores[i]})).sort((a,b)=>b.score-a.score)
  const best = ranked[0]
  const next = ranked.find(item=>item.key!==best.key)
  return best.score>=.38 && best.score-next.score>=.035 ? best.key : null
}

let worker, release
function disposeWorker(){
  worker?.terminate()
  worker=null
}
// At most one run per Workspace. Cache the model between tasks, not the
// question. Abort actually terminates inference, including a pending download.
export function planTools(goal, signal) {
  signal.throwIfAborted()
  if (process.env.NODE_ENV!=='development' || process.env.NEXT_PUBLIC_WORKSPACE_ROUTER!=='local' ||
      !['localhost','127.0.0.1'].includes(location.hostname) || !/[a-z]{3}/i.test(goal)) return null
  clearTimeout(release)
  return new Promise(resolve=>{
    let timer
    function finish(key,reset=false) {
      clearTimeout(timer)
      signal.removeEventListener('abort',cancel)
      if(worker) worker.onmessage=worker.onerror=null
      if(reset)disposeWorker()
      else release=setTimeout(disposeWorker,90000)
      resolve(key)
    }
    const cancel=()=>finish(null,true)
    try{
      worker ||= new Worker('/_workspace/router.mjs',{ type:'module' })
      timer=setTimeout(cancel,7000)
      signal.addEventListener('abort',cancel,{once:true})
      worker.onmessage=e=>finish(chooseSkill(e.data))
      worker.onerror=cancel
      worker.postMessage({goal,candidates:skills.map(([,text])=>text)})
    }catch{cancel()}
  })
}
