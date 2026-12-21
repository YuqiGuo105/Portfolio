import { getAnalyticsConsent } from './behaviorAnalytics';
import { createBrowserReporter } from './browserErrors.mjs';

export const browserDiagnostics = typeof window === 'undefined'
  ? null : createBrowserReporter(window, getAnalyticsConsent);
