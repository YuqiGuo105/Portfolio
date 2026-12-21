import Head from "next/head";
import Script from "next/script";
import { Fragment, useEffect, useRef } from "react";
import Router, { useRouter } from "next/router";
import SeoHead from "../src/components/SeoHead";
import MobilePullToRefresh from "../src/components/MobilePullToRefresh";
import TerminalLauncher from "../src/components/TerminalLauncher";
import ShareHost from "../src/components/share/ShareHost";
import dynamic from "next/dynamic";
import BrowserActionHost from "../src/components/BrowserActionHost";
import { startPageBehaviorTracking } from "../src/lib/behaviorAnalytics";
import { browserDiagnostics } from "../src/lib/browserDiagnostics";
import { isPrivateAnalyticsPage } from "../src/lib/analyticsPagePolicy.mjs";
import { employerUrl } from "../src/lib/currentRole.mjs";
import { hasChatWidget, isHomePageRoute } from "../src/lib/chatPagePolicy.mjs";
import { startHomeScrollReturn } from "../src/lib/homeScrollReturn.mjs";
import "../styles/globals.css";
import "../styles/carousel.css";
import "../styles/chatWidget.css";
import "../styles/chatWidgetModern.css";
import "../styles/chatWidgetAnswer.css";
import "../styles/chatWidgetParts.css";

const SITE_URL = "https://www.yuqi.site";
const ChatWidget = dynamic(() => import("../src/components/ChatWidget"), { ssr: false });
const HOME_KEYWORDS = "Yuqi Guo, 郭育奇, software engineer, backend engineer, distributed systems, system design, AI platform, portfolio";
const PROFILE_IMAGE_PATH = "/assets/images/yuqi-guo-profile-512.png";
const PROFILE_IMAGE_URL = `${SITE_URL}${PROFILE_IMAGE_PATH}`;
const PROFILE_IMAGE = {
  "@type": "ImageObject",
  "@id": `${SITE_URL}/#profile-image`,
  url: PROFILE_IMAGE_URL,
  contentUrl: PROFILE_IMAGE_URL,
  width: 512,
  height: 512,
  caption: "Yuqi Guo profile portrait",
};
const SITE_PROFILE_JSON_LD = [
  {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    "@id": `${SITE_URL}/#profile-page`,
    url: SITE_URL,
    name: "Yuqi Guo | Software Engineer Portfolio",
    description:
      "Portfolio of Yuqi Guo, a software engineer specializing in distributed systems, backend platforms, and AI infrastructure.",
    inLanguage: ["en-US", "zh-CN"],
    primaryImageOfPage: PROFILE_IMAGE,
    mainEntity: {
      "@id": `${SITE_URL}/#person`,
      "@type": "Person",
      name: "Yuqi Guo",
      alternateName: ["郭育奇", "YuqiGuo105"],
      identifier: "yuqi-guo",
      url: SITE_URL,
      image: { "@id": `${SITE_URL}/#profile-image` },
      jobTitle: "Software Engineer",
      description:
        "Software engineer specializing in backend systems, distributed platforms, and AI infrastructure.",
      knowsLanguage: ["English", "Chinese"],
      alumniOf: [
        {
          "@type": "CollegeOrUniversity",
          name: "Syracuse University",
          url: "https://www.syracuse.edu/",
        },
        {
          "@type": "CollegeOrUniversity",
          name: "University of Liverpool",
          url: "https://www.liverpool.ac.uk/",
        },
      ],
      knowsAbout: [
        "Distributed systems",
        "Backend engineering",
        "Microservices",
        "Event-driven architecture",
        "Artificial intelligence infrastructure",
      ],
      sameAs: [
        "https://github.com/YuqiGuo105",
        "https://www.linkedin.com/in/y-guo-6080733a5/",
      ],
    },
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    url: SITE_URL,
    name: "Yuqi Guo Portfolio",
    alternateName: ["yuqi.site", "郭育奇的个人网站"],
    description:
      "Software engineering portfolio covering distributed systems, backend platforms, AI infrastructure, projects, and technical writing.",
    inLanguage: ["en-US", "zh-CN"],
    author: { "@id": `${SITE_URL}/#person` },
    about: { "@id": `${SITE_URL}/#person` },
    potentialAction: {
      "@type": "SearchAction",
      target: `${SITE_URL}/blogs?tag={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  },
];

// The employer in structured data is the current one in the work history (pageProps.currentRole,
// set by the home page); between jobs the property is left out instead of naming a past employer.
function profileJsonLd(role) {
  if (!role?.company) return SITE_PROFILE_JSON_LD;
  const [page, ...rest] = SITE_PROFILE_JSON_LD;
  const url = employerUrl(role.company);
  const worksFor = { "@type": "Organization", name: role.company, ...(url ? { url } : {}) };
  return [{ ...page, mainEntity: { ...page.mainEntity, ...(role.title ? { jobTitle: role.title } : {}), worksFor } }, ...rest];
}

function MyApp({ Component, pageProps, err }) {
  const router = useRouter();
  const cleanupTracking = useRef(null);
  const isHomePage = isHomePageRoute(router.pathname);
  const recaptchaSiteKey = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY;
  const loadRecaptcha = recaptchaSiteKey && !isPrivateAnalyticsPage(router.asPath);

  useEffect(() => browserDiagnostics.listen(), []);
  // Next catches render failures before they can reach window.onerror.
  useEffect(() => {
    if (err) browserDiagnostics.report("render", err);
  }, [err]);
  useEffect(() => startHomeScrollReturn(Router), []);

  // One tracker owns page views and throttled scroll-depth checkpoints.
  useEffect(() => {
    const track = (url, options) => {
      cleanupTracking.current?.();
      cleanupTracking.current = startPageBehaviorTracking(url, options);
    };

    track(window.location.pathname);

    // Subsequent client-side navigations
    const handleRouteChange = (url) => track(url, { routeTransition: true });
    const handleRouteStart = (url) => {
      // Flush against the old page before Next replaces its URL and geometry.
      if (isPrivateAnalyticsPage(url)) cleanupTracking.current?.({ discard: true });
      else cleanupTracking.current?.();
      cleanupTracking.current = null;
    };
    const handleRouteError = (_error, url) => {
      if (!cleanupTracking.current) {
        cleanupTracking.current = startPageBehaviorTracking(window.location.pathname, { recordPageView: false });
      }
    };
    router.events.on("routeChangeStart", handleRouteStart);
    router.events.on("routeChangeError", handleRouteError);
    router.events.on("routeChangeComplete", handleRouteChange);
    return () => {
      router.events.off("routeChangeStart", handleRouteStart);
      router.events.off("routeChangeError", handleRouteError);
      router.events.off("routeChangeComplete", handleRouteChange);
      cleanupTracking.current?.();
      cleanupTracking.current = null;
    };
  }, [router.events]);

  return (
    <Fragment>
      {loadRecaptcha && (
        // reCAPTCHA only scores analytics events for bot filtering, so it loads
        // after the page is idle instead of competing with first paint.
        <Script
          id="recaptcha-enterprise"
          strategy="lazyOnload"
          src={`https://www.google.com/recaptcha/enterprise.js?render=${encodeURIComponent(recaptchaSiteKey)}`}
        />
      )}
      <Head>
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="alternate" type="application/rss+xml" title="Yuqi Guo — Technical Blog" href="/rss.xml" />
        {/* Title, description and Open Graph tags come from <SeoHead> only, so
            the homepage no longer emits two og:type / og:image sets. */}
        {isHomePage && (
          <>
            {profileJsonLd(pageProps.currentRole).map((entry) => (
              <script
                key={entry["@type"]}
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: JSON.stringify(entry) }}
              />
            ))}
          </>
        )}
        {/* <!-- Fonts --> */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css?family=Rubik%3A300%2C300i%2C400%2C400i%2C500%2C500i%2C600%2C600i%2C700%2C700i%2C800%2C800i%2C900%2C900i%7CSorts+Mill+Goudy&#038;display=swap"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css?family=Roboto%3A100%2C100italic%2C200%2C200italic%2C300%2C300italic%2C400%2C400italic%2C500%2C500italic%2C600%2C600italic%2C700%2C700italic%2C800%2C800italic%2C900%2C900italic%7CRoboto+Slab%3A100%2C100italic%2C200%2C200italic%2C300%2C300italic%2C400%2C400italic%2C500%2C500italic%2C600%2C600italic%2C700%2C700italic%2C800%2C800italic%2C900%2C900italic&#038;display=auto"
          type="text/css"
          media="all"
        />

        {/* <!-- CSS STYLES --> */}
        <link
          rel="stylesheet"
          href="/assets/css/vendors/bootstrap.css"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="/assets/fonts/font-awesome/css/font-awesome.css"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="/assets/css/vendors/magnific-popup.css"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="/assets/css/vendors/splitting.css"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="/assets/css/vendors/swiper.css"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="/assets/css/vendors/animate.css"
          type="text/css"
          media="all"
        />
        <link
          rel="stylesheet"
          href="/assets/css/main.css"
          type="text/css"
          media="all"
        />

        {/* <!-- Favicon --> */}
        <link rel="shortcut icon" href="/favicon.ico?v=20260818" type="image/x-icon" />
        <link rel="icon" href="/favicon.ico?v=20260818" type="image/x-icon" />
      </Head>
      {!Component.hasCustomSeo && (
        <SeoHead
          type={isHomePage ? "profile" : "website"}
          keywords={isHomePage ? HOME_KEYWORDS : undefined}
        />
      )}
      <MobilePullToRefresh />
      <Component {...pageProps} />{" "}
      <BrowserActionHost />
      {hasChatWidget(router.pathname) && <ChatWidget />}
      {/* ` or ⌘K opens the site terminal on every public page. */}
      {!router.pathname.startsWith("/admin") && <TerminalLauncher />}
      {!router.pathname.startsWith("/admin") && <ShareHost />}
    </Fragment>
  );
}

export default MyApp;
