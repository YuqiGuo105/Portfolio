import { AppWindow, Server, Database, Radio, ListOrdered, Cpu, Search, Sparkles, Mail, FileText, ShieldCheck, Layers } from 'lucide-react';

const icons = { client: AppWindow, service: Server, database: Database, stream: Radio,
  queue: ListOrdered, worker: Cpu, search: Search, ai: Sparkles, email: Mail,
  document: FileText, policy: ShieldCheck, cache: Layers };

export default function DiagramIcon({ kind = 'service', ...props }) {
  const Icon = icons[kind] || Server;
  return <Icon aria-hidden="true" strokeWidth={1.7} {...props} />;
}
