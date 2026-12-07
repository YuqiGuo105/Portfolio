import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/router';
import { AlertCircle, ArrowUpRight, Check, ChevronDown, Loader2, MapPin, Maximize2, MessageSquareText, Mic, MicOff, Minus, Phone, PhoneOff, X } from 'lucide-react';
import VoiceCallStage from './VoiceCallStage';
import { GoogleLiveSession } from '../lib/voice/googleLive.mjs';
import { QwenLiveSession } from '../lib/voice/qwenLive.mjs';
import { readVoicePage } from '../lib/voice/pageContext.mjs';
import { VOICE_TARGETS } from '../lib/voice/protocol.mjs';
import { BrowserVoiceAudio } from '../lib/voice/browserAudio.mjs';
import { releaseVoiceAudio } from '../lib/voice/audioActivation.mjs';
import styles from './LiveVoiceCall.module.css';

const LABELS = { ready: 'Mr. Pot is getting ready...', connecting: 'Mr. Pot is connecting...', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', ended: 'Call ended', error: 'Voice unavailable' };
const END_LABELS = { interrupted: 'Interrupted', 'call-ended': 'Call ended before this reply finished' };
const UNAVAILABLE = { daily_limit: 'Today\'s shared voice allowance is used up. Please return tomorrow.', monthly_limit: 'Voice is paused until next month to keep usage within budget.', busy: 'Mr. Pot is on another call. Please try shortly.', disabled: 'Voice is temporarily paused.', unavailable: 'Voice is temporarily unavailable. Please try later.', trial_ended: 'The approved local voice trial has ended.' };
// Deployment configuration, never a visitor choice or an automatic fallback.
const provider = process.env.NODE_ENV === 'development'
  && process.env.NEXT_PUBLIC_VOICE_DEFAULT_PROVIDER === 'qwen' ? 'qwen' : 'google';
// Who hears the call, named before the microphone opens. The relay's session answer says which.
const CARRIERS = { Qwen: 'Alibaba Cloud (Qwen)', Google: 'Google (Gemini)' };
// A visitor reads what a call does once per browser; after that a call starts as soon as it opens.
const NOTICE_KEY = 'yuqi_voice_notice_v1';
const noticeRead = () => { try { return window.localStorage.getItem(NOTICE_KEY) === '1'; } catch { return false; } };

export default function LiveVoiceCall({ onClose, onStateChange, audioActivation }) {
  const router = useRouter();
  const session = useRef(null);
  const captions = useRef(null);
  const latest = useRef(null);
  const dialog = useRef(null);
  const sceneLevel = useRef(null);
  const startedAt = useRef(0);
  const autoStarted = useRef(false);
  const activation = useRef(audioActivation);
  const mounted = useRef(false);
  const startRef = useRef(null);
  const shownTimer = useRef(null);
  const shownGlow = useRef(null);
  const callbacks = useRef({ onStateChange });
  callbacks.current = { onStateChange };
  const [state, setState] = useState({ status: 'ready', error: '' });
  const [muted, setMuted] = useState(false);
  const [history, setHistory] = useState([]);
  const [partial, setPartial] = useState({ user: '', assistant: '' });
  const [navigation, setNavigation] = useState(null);
  // The section Mr. Pot has just brought into view on the page, named in the call for a moment.
  const [shown, setShown] = useState('');
  const [config, setConfig] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [noticed, setNoticed] = useState(noticeRead);
  const active = ['connecting', 'listening', 'thinking', 'speaking'].includes(state.status);
  const connected = ['listening', 'thinking', 'speaking'].includes(state.status);

  useEffect(() => {
    dialog.current.querySelector('[aria-label="Close voice"]').focus();
  }, []);

  useEffect(() => {
    if (!connected) return;
    if (!startedAt.current) startedAt.current = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [connected]);

  useEffect(() => {
    if (active) return;
    const controller = new AbortController();
    setConfig(null);
    fetch(provider === 'qwen' ? '/api/voice/qwen/session' : '/api/voice/session', { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Voice configuration unavailable');
      const value = await response.json();
      if (!controller.signal.aborted) setConfig(value);
    }).catch(() => { if (!controller.signal.aborted) setConfig({ configured: false, reason: 'unavailable' }); });
    return () => controller.abort();
  }, [active]);

  useEffect(() => {
    mounted.current = true;
    const preparedAudio = activation.current;
    const pageChanged = () => session.current?.pageChanged();
    const pageHidden = () => {
      if (document.visibilityState === 'hidden') session.current?.close('Call ended when the page became hidden.');
    };
    const pageExit = () => session.current?.close();
    router.events.on('routeChangeComplete', pageChanged);
    document.addEventListener('visibilitychange', pageHidden);
    window.addEventListener('pagehide', pageExit);
    return () => {
      mounted.current = false;
      clearTimeout(shownTimer.current);
      shownGlow.current?.cancel();
      const call = session.current;
      session.current = null;
      call?.close();
      // React's development effect replay must not discard the click's audio activation.
      queueMicrotask(() => { if (!mounted.current) releaseVoiceAudio(preparedAudio); });
      callbacks.current.onStateChange?.('idle');
      router.events.off('routeChangeComplete', pageChanged);
      document.removeEventListener('visibilitychange', pageHidden);
      window.removeEventListener('pagehide', pageExit);
    };
  }, [router.events]);

  // Both the full transcript and the two caption lines keep their newest words in view.
  useEffect(() => {
    if (captions.current) captions.current.scrollTop = captions.current.scrollHeight;
    const box = latest.current;
    if (!box) return;
    box.scrollTop = box.scrollHeight;
    box.dataset.clipped = String(box.scrollHeight > box.clientHeight + 1);
  }, [history, partial, navigation, shown, transcriptOpen, collapsed, state.error]);

  // The page follows the conversation: the section being talked about comes into view and its
  // heading lights up briefly. Nothing navigates, so the call goes on; only this site's own
  // section anchors are ever followed.
  const showSection = target => {
    if (!Object.values(VOICE_TARGETS).some(known => known.href === target.href)) return;
    const element = document.getElementById(target.href.split('#')[1]);
    if (!element) return;
    clearTimeout(shownTimer.current);
    shownGlow.current?.cancel();
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Leave the heading a little below the top edge, clear of the site header.
    const margin = element.style.scrollMarginTop;
    element.style.scrollMarginTop = '18vh';
    element.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    element.style.scrollMarginTop = margin;
    // A glow that runs beside whatever the page itself animates on this heading, and leaves no trace.
    const ring = { borderRadius: '10px', outline: calm ? '2px solid #ff8059' : '2px solid rgba(255, 128, 89, 0)', outlineOffset: '8px' };
    shownGlow.current = element.animate?.(calm ? [ring, ring] : [
      { ...ring, boxShadow: '0 0 0 0 rgba(255, 128, 89, 0)', backgroundColor: 'rgba(255, 128, 89, 0)' },
      { ...ring, boxShadow: '0 0 0 10px rgba(255, 128, 89, 0.24)', backgroundColor: 'rgba(255, 128, 89, 0.24)', offset: 0.14 },
      { ...ring, boxShadow: '0 0 0 16px rgba(255, 128, 89, 0)', backgroundColor: 'rgba(255, 128, 89, 0)' },
    ], { duration: 2600, easing: 'ease-out' }) || null;
    setShown(target.label);
    shownTimer.current = setTimeout(() => setShown(''), 4200);
  };

  const start = (preparedAudio) => {
    if (session.current && !session.current.closed) return;
    session.current?.close();
    setMuted(false);
    startedAt.current = 0;
    setElapsed(0);
    setHistory([]);
    setPartial({ user: '', assistant: '' });
    const Session = provider === 'qwen' ? QwenLiveSession : GoogleLiveSession;
    const call = new Session({
      audioFactory: options => new BrowserVoiceAudio({ ...options, activation: preparedAudio }),
      readPage: () => readVoicePage(),
      onState: next => {
        if (session.current !== call) return;
        setState(next);
        callbacks.current.onStateChange?.(['listening', 'thinking', 'speaking'].includes(next.status) ? next.status : next.status === 'connecting' ? 'thinking' : 'idle');
      },
      onLevel: value => {
        // One number drives the bars in the status line and the light behind Mr. Pot.
        dialog.current?.style.setProperty('--voice-level', String(value));
        sceneLevel.current?.(value);
      },
      onTranscript: turn => {
        if (session.current !== call) return;
        if (turn.final) {
          setHistory(previous => [...previous, turn].slice(-24));
          setPartial({ user: '', assistant: '' });
        } else setPartial(turn);
      },
      onNavigation: value => {
        if (session.current !== call) return;
        if (value?.show) showSection(value); else setNavigation(value);
      },
    });
    session.current = call;
    call.start();
  };
  startRef.current = start;

  useEffect(() => {
    if (!config || autoStarted.current) return;
    // The microphone stays closed until the visitor has read who processes the call.
    if (config.configured && !noticed) return;
    autoStarted.current = true;
    if (config.configured) startRef.current(activation.current);
    else {
      releaseVoiceAudio(activation.current);
      setState({ status: 'error', error: '' });
    }
  }, [config, noticed]);

  const acceptNotice = () => {
    try { window.localStorage.setItem(NOTICE_KEY, '1'); } catch { /* The call still starts; the notice shows again next time. */ }
    setNoticed(true);
  };

  const navigate = async () => {
    if (!session.current?.isNavigationCurrent(navigation)) { setNavigation(null); return; }
    if (!Object.values(VOICE_TARGETS).some(target => target.href === navigation.href)) return;
    const href = navigation.href;
    setNavigation(null);
    session.current.close();
    onClose();
    await router.push(href);
    document.getElementById(href.split('#')[1])?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  };

  const close = () => { session.current?.close(); onClose(); };
  const turns = [...history, partial].filter(turn => turn.user || turn.assistant);
  const last = turns.at(-1);
  // Configured, not yet started, and waiting for the visitor to read the notice.
  const holding = Boolean(config?.configured) && !noticed && state.status === 'ready';
  const waiting = !holding && (state.status === 'connecting' || state.status === 'ready');
  // One small sign beside the status: waiting, done, failed, muted, or the live line itself.
  const cue = holding ? <Phone size={15} /> : waiting ? <Loader2 size={16} className={styles.spinner} /> : state.status === 'ended' ? <Check size={16} />
    : state.status === 'error' ? <AlertCircle size={16} /> : muted ? <MicOff size={15} />
      : <span className={styles.meter} aria-hidden="true"><i /><i /><i /><i /><i /></span>;
  const time = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  return createPortal(<section ref={dialog} role="dialog" className={styles.call} aria-modal="false" aria-label="Live voice call" data-no-voice data-status={state.status} data-collapsed={collapsed}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (transcriptOpen) setTranscriptOpen(false); else close(); }
    }}>
    <header className={styles.header}>
      <div className={styles.identity}><h2>Mr. Pot<span>.</span></h2><span className={styles.kicker}>{collapsed ? LABELS[state.status] : 'Voice call'}</span></div>
      <div className={styles.headerActions}>
        {active && <span className={styles.timer} data-live={connected}>{time}</span>}
        <button type="button" title={collapsed ? 'Expand call' : 'Minimize call'} aria-label={collapsed ? 'Expand call' : 'Minimize call'} onClick={() => setCollapsed(value => !value)}>{collapsed ? <Maximize2 size={17} /> : <Minus size={18} />}</button>
        <button type="button" title="Close voice" aria-label="Close voice" onClick={close}><X size={22} /></button>
      </div>
    </header>
    <VoiceCallStage status={state.status} level={sceneLevel} visible={!collapsed && !transcriptOpen} />
    <section className={styles.conversation}>
      <div className={styles.status} role="status">{cue}<span>{holding ? 'Ready when you are' : muted && active ? 'Mic muted' : LABELS[state.status]}</span></div>
      {holding && <p className={styles.disclosure} data-voice-notice>
        Your voice is sent live to {CARRIERS[config.provider] || 'an AI voice service'} so Mr. Pot can hear and answer you. No audio is saved; a text transcript is kept privately for review. <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy</a>
      </p>}
      {state.error && <p className={styles.error} role="alert">{state.error}</p>}
      {/* One reason is enough: a failed call already says why. */}
      {config && !config.configured && !state.error && <p className={styles.error}>{UNAVAILABLE[config.reason] || 'Voice is temporarily unavailable. Please try later.'}</p>}
      {last && !transcriptOpen && <div ref={latest} className={styles.latest} aria-live="off">
        {last.user && <p className={styles.userCaption}>{last.user}</p>}
        {last.assistant && <p className={styles.assistantCaption}>{last.assistant}</p>}
        {END_LABELS[last.completion] && <p className={styles.turnNote}>{END_LABELS[last.completion]}</p>}
      </div>}
      {navigation && <button type="button" className={styles.destination} onClick={navigate}><span>{navigation.label}</span><ArrowUpRight size={15} /></button>}
      {shown && !navigation && <p className={styles.shownNote} role="status"><MapPin size={13} aria-hidden="true" />On the page: {shown}</p>}
    </section>
    {transcriptOpen && <aside className={styles.transcript} aria-label="Call transcript">
      <div className={styles.transcriptHeader}><h3>Conversation</h3><button type="button" title="Collapse transcript" aria-label="Collapse transcript" onClick={() => setTranscriptOpen(false)}><ChevronDown size={20} /></button></div>
      <div ref={captions} className={styles.captions} role="log" aria-label="Voice captions" aria-live="off">
        {turns.map((turn, index) => <div key={index}>
          {turn.user && <p><strong>You</strong>{turn.user}</p>}
          {turn.assistant && <p className={styles.potTurn}><strong>Mr. Pot</strong>{turn.assistant}</p>}
          {END_LABELS[turn.completion] && <p className={styles.turnNote}>{END_LABELS[turn.completion]}</p>}
        </div>)}
      </div>
    </aside>}
    <footer className={styles.footer}>
      <div className={styles.controls}>
        {active && <button type="button" className={styles.secondary} title={muted ? 'Unmute microphone' : 'Mute microphone'} aria-label={muted ? 'Unmute microphone' : 'Mute microphone'} aria-pressed={muted} disabled={state.status === 'connecting'} onClick={() => {
          session.current?.mute(!muted); setMuted(!muted);
        }}>{muted ? <MicOff size={22} /> : <Mic size={22} />}</button>}
        {holding ? <button type="button" className={styles.start} title="Start the call" onClick={acceptNotice}><Phone size={20} /><span>Start the call</span></button>
          : active ? <button type="button" className={styles.hangup} title="End call" aria-label="End call" onClick={() => session.current?.close()}><PhoneOff size={23} /></button>
          : state.status !== 'ready' && <button type="button" className={styles.start} title="Call Mr. Pot again" aria-label="Call Mr. Pot again" disabled={!config?.configured} onClick={() => start()}><Phone size={20} /><span>Call again</span></button>}
        <button type="button" className={styles.secondary} title="Show transcript" aria-label="Show transcript" aria-pressed={transcriptOpen} disabled={!turns.length} onClick={() => setTranscriptOpen(value => !value)}><MessageSquareText size={21} /></button>
      </div>
    </footer>
  </section>, document.body);
}
