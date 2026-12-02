import { useCallback, useEffect, useRef, useState } from 'react';

export default function useIntroPresentation(initialIntro, initialStatus = 'unavailable') {
  const [state, setState] = useState({ intro: initialIntro, status: initialIntro ? 'ready' : initialStatus });
  const request = useRef(null);
  const refresh = useCallback(() => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ intro: null, status: 'loading' });
    const timeout = setTimeout(() => controller.abort(), 6500);
    // One bounded recovery read, not polling. Public media never depends on a login cookie.
    return fetch('/api/media/intro', { credentials: 'omit', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Introduction unavailable');
        const result = await response.json();
        if (result.introStatus === 'absent') return { intro: null, status: 'absent' };
        if (result.introStatus !== 'ready' || result.intro?.id !== 'yuqi-intro' || !result.intro.src) throw new Error('Invalid introduction');
        return { intro: result.intro, status: 'ready' };
      })
      .catch(() => ({ intro: null, status: 'unavailable' }))
      .then(next => { if (request.current === controller) setState(next); })
      .finally(() => { clearTimeout(timeout); if (request.current === controller) request.current = null; });
  }, []);

  useEffect(() => {
    setState({ intro: initialIntro, status: initialIntro ? 'ready' : initialStatus });
    if (!initialIntro && initialStatus !== 'absent') refresh();
    return () => { const pending = request.current; request.current = null; pending?.abort(); };
  }, [initialIntro, initialStatus, refresh]);
  return { ...state, refresh };
}
