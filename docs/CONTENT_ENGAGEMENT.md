# Article and project engagement

`ContentEngagement` is shared by `/blog-single/[id]` and `/work-single/[id]`. Search results already navigate to those routes, so the entry path does not change. Life comments and the homepage are unchanged.

- Four independent reactions: like, love, insightful, smile. A second click removes that reaction.
- Counts and choices come from PostgreSQL, not localStorage. A unique content/visitor/reaction key makes repeated writes idempotent. PUT states the desired value rather than toggling blindly.
- Comments collect a name and plain-text body, no email. All new comments wait for owner review at `/admin/content-comments`. Existing approved technical-blog comments are copied without email addresses; Life rows and the original table are retained.
- Comment retries keep their request UUID. Reusing that UUID for different text returns 409. Reviewer changes also require the expected status, returning 409 on conflict.
- A signed HttpOnly, SameSite=Lax cookie remembers the anonymous browser for a year. Its keyed hash is stored, not the cookie or IP. This is browser-level deduplication, not proof of one vote per human: clearing cookies or changing browsers can create another identity.
- Reuse the existing Redis storage adapter in a separate `portfolio:content-engagement:v1:` namespace: reads 90/minute/IP, reactions 30/minute/IP, comments 3/minute/IP; writes also share a 600/minute global cap. Reads can fall back to local counters on Redis failure; writes fail closed with 503. Honeypot and bounded payload checks are additional controls, not a claim of perfect bot detection. No model calls or new services.
- Browser roles cannot read or write the new tables or call their RPC functions. Functions use SECURITY INVOKER, explicit service-role-only grants and RLS-protected tables. Only the existing administrator authorization can approve/hide a comment. Public responses omit visitor hashes and review identities.
- Loads once near the viewport; no polling, realtime subscription or homepage request. SQL performs counts (not a truncated REST row list). Comments paginate in batches of 20 and owner review in batches of 50 using timestamp plus UUID. Failures are shown as errors, not zero counts or success.

## Local review

Install PGlite in a separate test-tools directory, then:

```sh
PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite/dist/index.js \
  WATCHPACK_POLLING=true PORT=3176 node scripts/dev-engagement.mjs
```

Open `http://127.0.0.1:3176/admin/engagement-preview`. Project/Article and light/dark controls use the actual component. The local review disclosure exercises approval with the same API handler and SQL functions. This loopback-only development server uses an isolated PostgreSQL engine, sample content and a test owner. Nothing reaches the production database. Its data resets on server restart. The preview route returns 404 in production.

```sh
PGLITE_MODULE=/absolute/path/to/@electric-sql/pglite/dist/index.js \
  node --test tests/content-engagement*.test.mjs
npm test
npm run build
```

## Release

1. Review and apply `supabase/migrations/20261202022150_content_engagement.sql` once through the normal database migration process. This version is already applied to production; its filename matches the version assigned by the migration API, with SQL unchanged. Do not edit or rerun an already-applied migration. The legacy technical-comment INSERT path is closed after copying existing rows, so coordinate the frontend cutover; stale old tabs will receive an error instead of silently writing to the retired table. Existing Life permissions are unchanged.
2. Configure server-only `CONTENT_ENGAGEMENT_SECRET` (at least 24 characters), or reuse the existing `ANALYTICS_INGEST_HMAC_KEY` / `ANALYTICS_HMAC_SALT`. Never put the key in a NEXT_PUBLIC variable. Existing Supabase server credentials and Redis remain in use: Redis resolves `CONTENT_ENGAGEMENT_REDIS_URL`, then `DISCOVERY_REDIS_URL`, `VALKEY_URL`, `REDIS_URL`. Missing write storage/key fails closed.
3. Deploy the frontend/API, then verify guest choices survive refresh, pending comments are invisible publicly, owner approval makes them visible, and private/draft projects return 404.

The database access model follows [Supabase RLS guidance](https://supabase.com/docs/guides/database/postgres/row-level-security) and [function privilege guidance](https://supabase.com/docs/guides/database/functions). The implementation does not change existing content publication, emails, media or analytics semantics.

## Acceptance coverage

- Automated tests execute the migration and API handlers on PostgreSQL (PGlite), with and without a legacy comments table. Coverage includes idempotency, four reaction types, independent visitors, private drafts, moderation conflicts, hiding approved comments, pagination, role grants, SQL function privileges, forged cookies, CSRF, rate limits and storage failure.
- Built-in browser checks use the isolated local server: desktop at 1440px, mobile at 390px and 320px, light/dark themes, four reaction selections, cancellation, refresh persistence, comment submission, pending visibility and approval. Reaction targets are 44px high and the page has no horizontal overflow at the tested mobile widths.
- Production acceptance must be recorded separately from these local checks. Do not create public test comments on real articles; use rollback-only database checks or disposable content for write validation.
