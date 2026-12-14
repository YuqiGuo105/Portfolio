import { useEffect, useRef, useState } from "react";
import { trackWidget } from '../lib/widgetTelemetry';
import { createPortal } from "react-dom";
import { ArrowRight, ArrowUpRight, BriefcaseBusiness, Compass, Delete, FileText, FolderGit2, LayoutGrid, LoaderCircle, LockKeyhole, RotateCw, Search, SearchX, TriangleAlert, Video, X } from "lucide-react";
import { trackBehavior } from "../lib/behaviorAnalytics";
import styles from "../../styles/SearchOverlay.module.css";

const SOURCE_OPTIONS = [
  { value: "", label: "All", icon: LayoutGrid, topics: ["Kubernetes", "Kafka", "Spring Boot", "Open source"] },
  { value: "blog", label: "Articles", resultLabel: "Blog", kind: "Article", icon: FileText, url: "/blogs?type=technical",
    detail: "Engineering notes and practical guides", topics: ["Docker", "GitHub", "E2E testing"] },
  { value: "project", label: "Projects", resultLabel: "Projects", kind: "Project", icon: FolderGit2, url: "/works-list",
    detail: "Systems, apps and open source", topics: ["TalkNest", "Kafka", "Spring Boot"] },
  { value: "video", label: "Videos", resultLabel: "Video", kind: "Video", icon: Video, url: "/videos",
    detail: "Demos, chapters and captions", topics: ["Kafka", "MCP", "Kubernetes"] },
  { value: "life", label: "Life", resultLabel: "Life", kind: "Life", icon: Compass, url: "/blogs?type=life",
    detail: "Travel stories and personal reflections", topics: ["Salt Lake City", "California", "New York"] },
  { value: "resume", label: "Experience", resultLabel: "Resume", kind: "Experience", icon: BriefcaseBusiness, url: "/cv",
    detail: "Career, education and skills", topics: ["Goldman Sachs"] },
];

function matchPattern(query) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Mirror numeralonyms from ranked search without changing the displayed wording.
  const short = /^([a-z])(\d{1,2})([a-z])$/i.exec(query);
  const expanded = short ? `|\\b${short[1]}[a-z]{${short[2]}}${short[3]}\\b` : "";
  return new RegExp(literal + expanded, "i");
}

function highlight(text, pattern) {
  const hit = text?.match(pattern);
  if (!hit) return text;
  return <>{text.slice(0, hit.index)}<mark>{hit[0]}</mark>{text.slice(hit.index + hit[0].length)}</>;
}

function ResultRow({ item, onNavigate, pattern }) {
  const source = SOURCE_OPTIONS.find(option => option.resultLabel === item.source);
  const Icon = source?.icon || FileText;
  const tags = item.tags?.split(",").map(tag => tag.trim()).filter(Boolean).slice(0, 3).join(" · ");
  const title = highlight(item.title, pattern);
  const matchTitle = title !== item.title;
  const matchTags = !matchTitle && tags && pattern.test(tags);
  return (
    <a href={item.url} onClick={onNavigate} className={styles.result} data-source={source?.value} data-testid="search-result">
      <span className={styles.sourceIcon}><Icon size={20} aria-hidden="true" /></span>
      <div className={styles.resultContent}>
        <div className={styles.meta}>
          <span className={styles.kind}><Icon size={15} aria-hidden="true" />{source?.kind || item.source}</span>
          {item.sourceRequiresLogin && <span className={styles.lock}><LockKeyhole size={12} aria-hidden="true" />Sign in to read</span>}
          {tags && <span className={styles.tags}>{matchTags ? highlight(tags, pattern) : tags}</span>}
        </div>
        <h3>{title || "Untitled"}</h3>
        {item.description && <p className={styles.summary}>{matchTitle || matchTags ? item.description : highlight(item.description, pattern)}</p>}
      </div>
      <ArrowUpRight className={styles.resultArrow} size={18} aria-hidden="true" />
    </a>
  );
}

export default function SearchOverlay({ isOpen, onClose }) {
  useEffect(() => { if (isOpen) trackWidget('search'); }, [isOpen]);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [composing, setComposing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [results, setResults] = useState([]);
  const [total, setTotal] = useState(0);
  const [retry, setRetry] = useState(0);
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [querySuggestions, setQuerySuggestions] = useState([]);
  const [loadedKey, setLoadedKey] = useState(null);
  const discovery = process.env.NEXT_PUBLIC_DISCOVERY_ENABLED === '1';
  const inputRef = useRef(null);
  const dialogRef = useRef(null);
  const bodyRef = useRef(null);
  const closeRef = useRef(onClose);
  const searchMeta = useRef({});
  closeRef.current = onClose;
  const searchQuery = query.trim();
  const ready = !composing && searchQuery.length >= (discovery ? 2 : 1);
  const selectedSource = SOURCE_OPTIONS.find(option => option.value === source);
  const searchKey = `${source}:${searchQuery}`;
  const showingResults = ready && !error && loadedKey === searchKey && results.length > 0;

  useEffect(() => {
    if (!isOpen) {
      setQuery(""); setSource(""); setResults([]); setTotal(0); setError(false); setComposing(false); setSubmittedQuery(''); setQuerySuggestions([]);
      return undefined;
    }
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Follow the visible area above the software keyboard on iOS.
    const viewport = window.visualViewport;
    const overlay = dialogRef.current.parentElement;
    const fitViewport = () => {
      if (!viewport || viewport.scale !== 1) return;
      overlay.style.setProperty("--visible-height", viewport.height + "px");
      overlay.style.setProperty("--visible-top", viewport.offsetTop + "px");
    };
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);
    inputRef.current?.focus({ preventScroll: true });
    const handler = event => {
      if (event.key === "Escape" && !event.isComposing) closeRef.current();
      if (event.key !== "Tab") return;
      const elements = dialogRef.current?.querySelectorAll('input, button:not([disabled]):not([tabindex="-1"]), a[href]');
      const first = elements?.[0], last = elements?.[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.({ preventScroll: true });
    };
  }, [isOpen]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [searchKey]);

  useEffect(() => {
    if (!isOpen || !ready) {
      setLoadedKey(null);
      setResults([]); setTotal(0); setError(false); setLoading(false);
      setQuerySuggestions([]);
      return undefined;
    }
    const controller = new AbortController();
    let disposed = false;
    let deadline;
    setLoading(true); setError(false); setQuerySuggestions([]);
    const timer = setTimeout(async () => {
      deadline = setTimeout(() => {
        controller.abort();
        if (!disposed) { setError(true); setResults([]); setTotal(0); setLoading(false); }
      }, 18000);
      const params = new URLSearchParams({ q: searchQuery, limit: "20" });
      if (source) params.set("source", source);
      const enhanced = discovery && ['', 'project', 'blog'].includes(source);
      const typeahead = enhanced && submittedQuery !== searchQuery;
      if (enhanced && !typeahead) params.set('semantic', '1');
      try {
        const response = await fetch(`${enhanced ? `/api/discovery/${typeahead ? 'suggest' : 'search'}` : '/api/search'}?${params}`, { signal: controller.signal });
        if (!response.ok && (!enhanced || response.status === 429)) throw new Error("Search unavailable");
        let payload = response.ok ? await response.json() : {};
        if (disposed || controller.signal.aborted) return;
        const suggestions = payload.suggestions?.filter(item => item.kind === 'query') || [];
        // A hints-only response (older deployments) is not a complete search.
        if (enhanced && !Array.isArray(payload.results)) {
          params.delete('semantic');
          const fallback = await fetch(`/api/search?${params}`, { signal: controller.signal });
          if (!fallback.ok) throw new Error("Search unavailable");
          payload = await fallback.json();
          if (disposed || controller.signal.aborted) return;
        }
        if (!Array.isArray(payload.results)) throw new Error("Invalid search response");
        setLoadedKey(searchKey); setQuerySuggestions(suggestions);
        setResults(payload.results); setTotal(payload.total ?? payload.results.length);
        searchMeta.current = { requestId: payload.requestId, modelVersion: payload.modelVersion };
        if (!typeahead) trackBehavior("search_performed", { properties: { component: "search", resultCount: payload.total || 0,
          modelVersion: payload.modelVersion, recommendationRequestId: payload.requestId } });
      } catch (err) {
        if (!disposed && !controller.signal.aborted) { setError(true); setResults([]); setTotal(0); }
      } finally {
        clearTimeout(deadline);
        if (!disposed && !controller.signal.aborted) setLoading(false);
      }
    }, 250);
    return () => { disposed = true; clearTimeout(timer); clearTimeout(deadline); controller.abort(); };
  }, [searchKey, searchQuery, source, isOpen, ready, retry, submittedQuery, discovery]);

  const clearSearch = () => { setQuery(""); setSubmittedQuery(''); inputRef.current?.focus(); };
  const submit = () => {
    if (!ready) return;
    if (discovery) setSubmittedQuery(searchQuery);
    if (window.matchMedia?.("(pointer: coarse)").matches) inputRef.current?.blur();
  };
  const moveResult = event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key) || event.nativeEvent.isComposing || !showingResults) return;
    const links = [...bodyRef.current.querySelectorAll('[data-testid="search-result"]')];
    const index = links.indexOf(event.target);
    if (event.target !== inputRef.current && index === -1) return;
    event.preventDefault();
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    (links[next] || inputRef.current).focus();
  };
  const chooseTab = (event, index) => {
    const direction = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!direction && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? SOURCE_OPTIONS.length - 1
      : (index + direction + SOURCE_OPTIONS.length) % SOURCE_OPTIONS.length;
    setSource(SOURCE_OPTIONS[next].value);
    dialogRef.current?.querySelectorAll('[role="tab"]')[next]?.focus();
  };

  if (!isOpen || typeof document === "undefined") return null;
  const pattern = showingResults ? matchPattern(searchQuery.normalize("NFKC")) : null;
  return createPortal(
    <div className={styles.overlay} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-label="Search portfolio" className={styles.panel} data-testid="search-panel" onKeyDown={moveResult}>
        <header className={styles.header}>
          <div className={styles.searchBox}>
            <Search size={24} strokeWidth={1.8} aria-hidden="true" />
            <input ref={inputRef} value={query} onChange={event => { setQuery(event.target.value); setSubmittedQuery(''); }}
              onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
              placeholder={source ? `Search ${selectedSource.label.toLowerCase()}` : "Search portfolio"} aria-label="Search"
              maxLength={300} autoComplete="off" spellCheck={false} enterKeyHint="search" autoCapitalize="none"
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); submit(); }
              }} />
            {query && <button type="button" className={styles.iconButton} onClick={clearSearch} aria-label="Clear search" title="Clear search"><Delete size={19} aria-hidden="true" /></button>}
            {discovery && ready && <button type="button" className={`${styles.iconButton} ${styles.submit}`} onClick={submit} aria-label={source ? `Search ${selectedSource.label}` : "Search all content"} title="Search">
              {loading && submittedQuery === searchQuery ? <LoaderCircle className={styles.spinner} size={19} aria-hidden="true" /> : <ArrowRight size={20} aria-hidden="true" />}
            </button>}
          </div>
          <button type="button" onClick={onClose} className={`${styles.iconButton} ${styles.close}`} aria-label="Close search" title="Close search"><X size={21} aria-hidden="true" /></button>
        </header>
        <div className={styles.filterBar}>
          <div className={styles.tabs} role="tablist" aria-label="Content type">
            {SOURCE_OPTIONS.map((option, index) => <button key={option.value} type="button" role="tab" id={`search-tab-${index}`} aria-selected={source === option.value}
              aria-controls="search-content" tabIndex={source === option.value ? 0 : -1} onKeyDown={event => chooseTab(event, index)} onClick={() => setSource(option.value)}>
              <option.icon size={15} aria-hidden="true" />{option.label}
            </button>)}
          </div>
          {showingResults && <span className={styles.count}>{total} {total === 1 ? "result" : "results"}</span>}
        </div>
        <div ref={bodyRef} className={styles.body} id="search-content" role="tabpanel" aria-labelledby={`search-tab-${SOURCE_OPTIONS.indexOf(selectedSource)}`} aria-busy={loading}>
          {!error && querySuggestions.length > 0 && <div className={styles.querySuggestions} aria-label="Suggested searches">{querySuggestions.map(item => <button type="button" key={item.text} onClick={() => { setQuery(item.text); setSubmittedQuery(item.text); }}><Search size={14} aria-hidden="true" />{item.text}</button>)}</div>}
          <p className={styles.srOnly} role="status" aria-live="polite">{loading ? "Searching" : error ? "Search unavailable" : ready ? `${total} results` : "Search ready"}</p>
          {ready && !error && !showingResults && (loading || loadedKey !== searchKey) ? <div className={styles.loading} aria-hidden="true">
            {[0, 1, 2].map(i => <div className={styles.skeleton} key={i}><span /><div><span /><span /><span /></div></div>)}
          </div> : error ? <div className={styles.empty}>
            <TriangleAlert size={32} aria-hidden="true" /><h3>Search temporarily unavailable</h3>
            <p>Your search is still here.</p><button type="button" className={styles.action} onClick={() => { setRetry(value => value + 1); inputRef.current?.focus(); }}><RotateCw size={16} aria-hidden="true" />Try again</button>
          </div> : !ready ? <div className={styles.explore}>
            <h3 className={styles.sectionLabel}>Suggested searches</h3>
            <div className={styles.querySuggestions}>
              {selectedSource.topics.map(topic => <button key={topic} type="button" onClick={() => {
                setQuery(topic);
                if (!window.matchMedia?.("(pointer: coarse)").matches) inputRef.current?.focus();
              }}>
                {topic}<ArrowUpRight size={14} aria-hidden="true" />
              </button>)}
            </div>
            <h3 className={styles.sectionLabel}>Browse</h3>
            {SOURCE_OPTIONS.filter(option => option.url && (!source || source === option.value)).map(({ label, detail, url, value, icon: Icon }) => <a key={url} href={url} onClick={onClose} className={styles.collection} data-source={value}>
              <span className={styles.sourceIcon}><Icon size={21} aria-hidden="true" /></span>
              <div><strong>{label}</strong><span>{detail}</span></div><ArrowRight size={18} aria-hidden="true" />
            </a>)}
          </div> : results.length === 0 ? <div className={styles.empty}>
            <SearchX size={34} aria-hidden="true" /><h3>No matches{source ? ` in ${selectedSource.label}` : ""}</h3>
            <p className={styles.emptyQuery}>&ldquo;{searchQuery}&rdquo;</p>
            {source ? <button type="button" className={styles.action} onClick={() => { setSource(""); inputRef.current?.focus(); }}><Search size={16} aria-hidden="true" />Search all content</button>
              : <button type="button" className={styles.action} onClick={clearSearch}><X size={16} aria-hidden="true" />Clear search</button>}
          </div> : <>
            {results.map(item => <ResultRow key={`${item.source}-${item.id}`} item={item} pattern={pattern} onNavigate={() => {
              trackBehavior("search_result_clicked", { target: item.url, properties: { component: "search", contentId: item.source !== "Video" && searchMeta.current.modelVersion?.startsWith('discovery-') ? item.id : item.sourceId,
                contentType: item.sourceTable, rank: item.rank, modelVersion: searchMeta.current.modelVersion,
                recommendationRequestId: searchMeta.current.requestId } });
              onClose();
            }} />)}
          </>}
        </div>
      </section>
    </div>, document.body
  );
}
