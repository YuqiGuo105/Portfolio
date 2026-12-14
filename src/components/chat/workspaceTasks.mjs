import { Activity, Bot, Compass, GitBranch, Mail, Play, Search, UserRound, Waypoints } from "lucide-react"

// Both entry points dispatch the same prompts. Only the local catalog key
// crosses the document boundary, never arbitrary instructions from the reader.
export const workspaceTasks = [
  {id:"tour", icon:Compass, label:"Portfolio tour", subtitle:"Experience, projects and open source",
    prompt:"Show me around Yuqi's portfolio."},
  {id:"research", icon:Search, label:"Cross-source research", subtitle:"Kafka retries and duplicate delivery",
    prompt:"Research Kafka retries and duplicate delivery across services."},
  {id:"videos", icon:Play, label:"Recommend videos", subtitle:"Demos of distributed systems",
    prompt:"Recommend videos about Kafka and distributed systems."},
  {id:"publish", icon:GitBranch, label:"Publishing pipeline",
    prompt:"Show how publishing reaches Kafka, search and notifications."},
  {id:"fit", icon:UserRound, label:"Role fit review",
    prompt:"Compare Java, Kafka, Spring Boot and Spark against Yuqi's project."},
  {id:"visitors", icon:Activity, label:"Visitor analytics", prompt:"Trace the visitor analytics workflow."},
  {id:"answers", icon:Bot, label:"AI answer pipeline", prompt:"How does the AI agent retrieve evidence?"},
  {id:"notify", icon:Mail, label:"Notification delivery", prompt:"Trace notification delivery."},
  {id:"mcp", icon:Waypoints, label:"MCP tool execution", prompt:"Walk through an MCP tool call."},
]
