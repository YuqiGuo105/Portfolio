import Layout from "../../src/layout/Layout";
import RelatedContent from "../../src/components/discovery/RelatedContent";
import { useRouter } from 'next/router';
import { useRef } from 'react';
import ArticleDiagrams from '../../src/components/ArticleDiagrams';
import SeoHead, { absoluteUrl } from "../../src/components/SeoHead";
import ContentEngagement from "../../src/components/ContentEngagement";
import { supabaseServer } from '../../src/supabase/supabaseServer';
// isomorphic-dompurify pulls in jsdom, whose optional native deps are not
// available in Vercel's Node.js serverless runtime — loading it threw at
// request time and served 500s for every blog-single view. sanitize-html
// is pure JS and works identically in local Node and on Vercel.
import { sanitizeArticle } from '../../src/lib/sanitizeHtml';
import { renderMedia } from '../../src/lib/media/render';
import MediaEnhancer from '../../src/components/media/MediaEnhancer';
import DemoVideo from '../../src/components/media/DemoVideo';
import { demoForContent } from '../../src/lib/media/demoCatalog.mjs';
import { loadMediaCatalog, MEDIA_RETRY_SECONDS, REQUEST_READ_TIMEOUTS_MS } from '../../src/lib/media/publishedCatalog.mjs';

/**
 * Server-rendered blog detail. Fetching + sanitizing on the server means
 * Googlebot receives the full article HTML on the first byte instead of
 * a `<div>Loading...</div>` shell (the CSR version was invisible to the
 * crawler).
 */
export async function getServerSideProps({ params, res }) {
  const { id } = params;

  const { data, error } = await supabaseServer
    .from('Blogs')
    .select('id,title,description,content,category,date,tags')
    .eq('id', id)
    .single();

  if (error || !data) {
    // Row missing → real 404 so Google drops the URL from the index
    // (a soft 200 with "not found" body would keep it around).
    return { notFound: true };
  }

  // Sanitize once on the server. The client component just prints the
  // already-clean HTML, keeping the sanitizer out of the hydration path.
  const sanitizedContent = await renderMedia(sanitizeArticle(data.content), supabaseServer);

  // Short cache on the CDN + stale-while-revalidate so a burst of hits
  // does not spam Supabase, but publishing a fresh post shows up within
  // ~1 minute anyway.
  const media = await loadMediaCatalog(supabaseServer, undefined, { timeouts: REQUEST_READ_TIMEOUTS_MS });
  if (res) {
    res.setHeader(
      'Cache-Control',
      // A copy rendered without its video is kept only briefly, so the next render can bring it back.
      media.degraded ? `public, s-maxage=${MEDIA_RETRY_SECONDS}` : 'public, s-maxage=60, stale-while-revalidate=600'
    );
  }

  return {
    props: {
      demo: demoForContent(media.demos, `blog:${id}`),
      blog: {
        id: data.id,
        title: data.title || '',
        description: data.description || '',
        content: sanitizedContent,
        category: data.category || '',
        date: data.date || '',
        tags: data.tags || '',
        createdAt: data.date || null,
        updatedAt: data.date || null,
      },
    },
  };
}

const BlogSingle = ({ blog, demo = null }) => {
  const router = useRouter();
  const articleRef = useRef(null);

  // Trim the sanitized HTML to a plain-text excerpt for the meta
  // description when the row does not carry an explicit one.
  const metaDescription = (blog.description
    || (blog.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  ).slice(0, 200);

  const canonical = absoluteUrl(`/blog-single/${blog.id}`);

  // Article schema drives Google's article rich results (headline,
  // author byline, publish date).
  const articleLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: blog.title,
    description: metaDescription,
    author: { '@type': 'Person', name: 'Yuqi Guo' },
    datePublished: blog.date || blog.createdAt || undefined,
    dateModified: blog.updatedAt || blog.date || blog.createdAt || undefined,
    mainEntityOfPage: canonical,
    url: canonical,
    articleSection: blog.category || undefined,
    keywords: blog.tags || undefined,
  };

  return (
    <>
      <SeoHead
        title={blog.title}
        description={metaDescription}
        url={canonical}
        type="article"
        jsonLd={articleLd}
      />
      <Layout extraWrapClass={"single-post"}>
      {/* Section Started Heading */}
      <section className="section section-inner started-heading">
        <div className="container">
          <div className="row">
            <div className="col-xs-12 col-sm-12 col-md-12 col-lg-12">
              {/* titles */}
              <div className="m-titles">
                <h1 className="m-title">{blog.title}</h1>
                <div className="m-category">
                  <a
                    href="#"
                    rel="category tag"
                    
                  >
                    {blog.category}
                  </a>{" "}
                  / {blog.date}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
      {/* Single Post */}
      <section className="section section-inner m-archive">
        <div className="container">
          <div className="row">
            <div className="col-xs-12 col-sm-12 col-md-12 col-lg-10 offset-1">

              {/* content */}
              <div className="description">
                <div
                  className="post-content"
                >

                  {demo && <div id="article-video"><DemoVideo demo={demo} /></div>}
                  <div className="post-content" ref={articleRef} dangerouslySetInnerHTML={{__html: blog.content}}></div>
                  <ArticleDiagrams articleRef={articleRef} contentKey={blog.content} />
                  <MediaEnhancer html={blog.content} />

                  {/* Tags Section */}
                  <span className="tags-links">
                     <span>Tags:</span>
                    {blog.tags && blog.tags.split(',').map((tag, index) => (
                      <a
                        href={`/blogs?tag=${encodeURIComponent(tag.trim())}`}
                        key={index}
                        onClick={(e) => {
                          e.preventDefault();
                          router.push(`/blogs?tag=${encodeURIComponent(tag.trim())}`);
                        }}
                      >
                        {tag.trim()}
                      </a>
                    ))}
                    </span>

                </div>
              </div>

              {/* Comments Section */}
              <ContentEngagement contentId={String(blog.id)} contentType="BLOG" />
            </div>

          </div>
        </div>
      </section>
      <RelatedContent contentId={`blog:${blog.id}`} />
    </Layout>
    </>
  );
};
export default BlogSingle;
