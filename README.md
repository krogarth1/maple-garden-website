# Maple Garden Skincare, Meditation & Wellbeing — Website

Plain static HTML/CSS/JS site, plus a small Cloudflare Worker for the contact form and the Google Reviews/Instagram proxies. No build step, no framework for the site itself.

## Structure

```
index.html                 Home
treatments-services.html   Full treatment menu & prices
about.html                 Andrea's story & qualifications
faq.html                   Frequently asked questions (native <details> accordions, no JS)
contact.html                Contact details + booking enquiry form
404.html                   Custom not-found page
css/style.css               All styling (sage/cream/terracotta palette)
js/script.js                 Mobile nav toggle only
js/instagram.js              Instagram post carousel on the homepage (via /api/instagram)
images/favicon.png, apple-touch-icon.png, og-cover.jpg   Generated from images/raw/logo/logo.jpg via scripts/build-logo-assets.js
images/logo/brand-icon.webp  Icon-only crop of the logo, used in the header
robots.txt, sitemap.xml     SEO crawling files
src/worker.js                Cloudflare Worker entry point — handles /api/contact, /api/google-reviews and /api/instagram, otherwise serves static assets
wrangler.jsonc                Worker config: entry point, compatibility date, static assets binding
```

## Hosting

Live on **Cloudflare Workers** (with static assets) at `https://maplegardenwellbeing.co.uk/`, deployed via **Workers Builds** — Cloudflare's git-connected CI/CD, installed as a GitHub App on https://github.com/krogarth1/maple-garden-website. Push to `main` and the live site rebuilds and deploys within a minute or two; build status shows up as a GitHub check run on the commit (linking to the build log in the Cloudflare dashboard).

This is **not** Cloudflare Pages, despite the project living under the "Workers & Pages" section of the dashboard — Pages-specific conventions (a `functions/` directory, auto-discovered routes) do not apply here. Routing and static-asset serving are both defined explicitly in `wrangler.jsonc`:

- `main: src/worker.js` — every request first hits this Worker script. It handles `/api/contact`, `/api/google-reviews` and `/api/instagram` itself and calls `env.ASSETS.fetch(request)` for everything else.
- `assets.directory: "./"` — serves the repo root as static assets (this is why `.assetsignore` exists — see below).
- `assets.not_found_handling: "404-page"` — serves `404.html` (with a real 404 status) for unmatched routes.

`.assetsignore` in the repo root tells the Worker's static asset bundler which files to exclude from being served as assets (`node_modules`, `.git`, `src` — the Worker's own source — `wrangler.jsonc` itself, etc. — see that file for the full list).

GitHub Pages was used for the initial build only, before the custom domain and Cloudflare setup were in place, and has since been disabled in the repo's Settings → Pages. The `.nojekyll` file is a harmless leftover from that period and isn't needed here, but doesn't hurt anything by staying.

## Before going live — action items

1. **Contact form**: the form on `contact.html` submits in the background via `fetch()` (see the inline `<script>` right after the form) to `/api/contact` on this site's own Worker (`src/worker.js`). The Worker:
   - drops the submission silently (while reporting success) if the hidden honeypot field `_honey` is filled in;
   - verifies the **Cloudflare Turnstile** token from the widget in the form with Cloudflare's `siteverify` API, rejecting the submission if it fails;
   - forwards the enquiry to a Google Apps Script Web App (`APPS_SCRIPT_URL` in `src/worker.js`) together with a shared secret. That script is bound to a Google Sheet ("Maple Garden — Contact Enquiries") owned by `maplegardenwellbeing@gmail.com`. It appends a row (Timestamp, Name, Email, Phone, Gender, Treatment, Message), emails Andrea a copy via `MailApp.sendEmail` and replies with the body `ok`.

   The page only shows the thank-you message (`contact.html?sent=1`) once the Worker has received that `ok`. Otherwise it shows the error message, which points visitors to phone and email. The Sheet is the source of truth if an email notification ever fails to arrive.

   **Why it's built this way**: the Apps Script `/exec` URL used to be the form's `action`, so spam bots harvested it and posted to it directly, bypassing the page and the honeypot entirely. The script now ignores any request without the shared secret, and only the Worker holds that secret, so every enquiry has to pass Turnstile first. The `/exec` URL is no longer in any served file, though bots that already have it can still reach it; they just get `forbidden`.

   **Configuration** (none of it expires):
   - **Turnstile widget**: Cloudflare dashboard → Turnstile, hostname `maplegardenwellbeing.co.uk`. Its *site key* is public and goes in `contact.html` (`data-sitekey`). Its *secret key* is the Worker secret `TURNSTILE_SECRET_KEY`.
   - **Shared secret**: a random string (e.g. `openssl rand -hex 32`) stored in two places that must match: the Worker secret `CONTACT_FORM_SECRET`, and the Apps Script project's Script Properties (Project Settings → Script properties → `CONTACT_FORM_SECRET`).
   - Add both Worker secrets with the **Encrypt** option (Settings → Variables and Secrets, Production and Preview), for the same reason as `BEHOLD_FEED_ID` below: plaintext variables are wiped on every deploy. If either is missing, `/api/contact` returns a 500 and visitors see the error message.

   The script itself lives in the Sheet's Extensions → Apps Script editor, not in this repo's build. `google-apps-script.gs` at the repo root is a manually kept copy for version history and reference only (excluded from the served assets via `.assetsignore`). To change the live behaviour, edit in the Apps Script editor (and update `google-apps-script.gs` to match), then **Deploy → Manage deployments → edit the existing deployment → New version**. Saving alone does not update the live URL, and creating a *new* deployment gives a different URL that `APPS_SCRIPT_URL` would then need updating to.
2. **Google Reviews widget**: the "What clients say on Google" section on `index.html` pulls live reviews via `js/google-reviews.js`, which calls `/api/google-reviews` — handled by the Worker (`src/worker.js`), which proxies the Google Places API (New) server-side so the API key never reaches the browser. Set `GOOGLE_PLACES_API_KEY` as a **secret** in the Cloudflare dashboard for this Worker (Settings → Variables and Secrets, for both Production and Preview), then trigger a redeploy for it to take effect. The key needs the Places API (New) enabled in Google Cloud; no HTTP referrer restriction is needed since the key is never client-side, but you can still restrict it to the Places API (New) specifically as defense in depth. The Place ID is set in both `js/google-reviews.js` and `src/worker.js` as `ChIJPUUzaPCve0gRNIxGLjYTn_4` (Maple Garden Skincare, Meditation & Wellbeing). Until the secret is set, the Worker returns a 500 for that route and the widget falls back to the three static testimonials already in the HTML. The Worker also caches the Places API response at Cloudflare's edge for 1 hour, so it isn't re-fetched on every page load. **Important**: an earlier version of this file had the key committed in plaintext — that key is permanently exposed in git history even though it's now removed from the working tree, so it must be revoked/regenerated in Google Cloud Console rather than reused (this was already done once; if the key is ever exposed again, rotate it again rather than reusing it).

3. **Instagram feed**: the "Follow along on Instagram" section on `index.html` is a carousel of Andrea's recent posts (image, caption, date, link to the post), rendered by `js/instagram.js` from `/api/instagram` — handled by the Worker (`src/worker.js`), which proxies a **[Behold](https://behold.so) JSON feed** and caches it at the edge for 6 hours.

   Behold sits in front of the Instagram API and owns the access token, which is the whole point of using it. Going direct to Meta's Instagram API would mean this site holding a long-lived token that **expires every 60 days** and can only be refreshed while it is still alive — once it lapses, recovery needs a human doing the Instagram login consent in a browser, which can't be automated. Cloudflare Worker secrets are also read-only at runtime, so a self-refreshing token would need a KV namespace plus a Cron Trigger just to store and rotate it. Behold removes all of that; there is no token in this repo or in the Cloudflare dashboard.

   **Setup**: create a Behold account, connect the Instagram account, create a feed, and copy its feed URL (`https://feeds.behold.so/<FEED_ID>`). Set that as `BEHOLD_FEED_ID` in the Cloudflare dashboard for this Worker (Settings → Variables and Secrets, Production and Preview), then redeploy. The full URL and the bare ID both work; the Worker takes the last path segment either way. **Add it as a secret (the "Encrypt" option), not a plaintext variable** — the feed URL isn't sensitive, but every Workers Builds deploy runs `wrangler deploy`, which replaces the Worker's plaintext variables with the `vars` in `wrangler.jsonc` (there are none), so a plaintext `BEHOLD_FEED_ID` is silently wiped on the next push. Secrets survive deploys. Until it is set, the Worker returns a 500 for that route and the carousel falls back to the three static slides already in the HTML (site photos with site copy, linking to the profile rather than to individual posts).

   **Constraints worth knowing**: Andrea's Instagram must stay a **Business or Creator** account — Behold uses Meta's API underneath, which does not serve personal accounts. Behold's free tier allows 1 source, 1 feed, 6 posts, a once-daily refresh and 1,200 feed views/month; the Worker's 6-hour edge cache means visitor traffic does not touch that quota, since the Worker fetches Behold a handful of times a day regardless of how many people visit. The Worker also trims the response down to the fields the carousel renders, and deliberately uses Behold's re-hosted `sizes` image URLs rather than Instagram's own `mediaUrl`, which is a signed link that would expire inside the cache window. The one exception is video: Behold doesn't re-host videos, so for video and reel posts the Worker also passes through Instagram's signed MP4 link, which the carousel plays muted and inline while that slide is on screen (skipped for visitors with reduced motion turned on). That link expires about a day and a half after Behold fetches it; Behold's daily refresh normally renews it well before then, and if it ever fails to load, the slide just shows the still image as before.

## SEO already built in

- Unique, keyword-targeted `<title>` and meta description per page (e.g. "Massage & Wellbeing Therapist in Urmston").
- `HealthAndBeautyBusiness` JSON-LD structured data (name, address, phone, email, socials, services) on the homepage, plus `Person` schema for Andrea on the About page and `BreadcrumbList` schema on inner pages — helps Google show rich results.
- Semantic HTML5 (`header`/`nav`/`main`/`article`/`footer`, one `<h1>` per page, logical heading order).
- `robots.txt` + `sitemap.xml` for crawling/indexing.
- Fast by default: no JS framework, no render-blocking scripts, system-first font stack with `font-display: swap`, minimal CSS/JS payload.
- Mobile-responsive (flexbox/grid, hamburger nav under 860px).
- Canonical tags to avoid duplicate-content issues.

## Recommended next SEO steps (outside the code)

1. Set up and verify a **Google Business Profile** for Urmston — this matters more than the website itself for local "near me" searches.
2. Submit `sitemap.xml` in **Google Search Console** once live.
3. Get listed on local directories (Bark, Treatwell, Fresha if taking bookings, local Urmston/Trafford business listings) — each is a backlink and a trust signal.
4. Ask happy clients for **Google reviews** — review count/rating is a major local ranking factor for this kind of business.
5. Once you have real photos, add descriptive `alt` text (e.g. `alt="Hot stone massage treatment room at Maple Garden, Urmston"`) — currently all icons are decorative SVGs marked `aria-hidden`, so there's nothing to fix there yet, but real photos will need alt text.

## Editing content

Everything is plain HTML — open any `.html` file in a text editor and edit directly. Treatment prices/descriptions live in `treatments-services.html` inside `<div class="treatment-item">` blocks; update both the visible text and the matching entry in the JSON-LD block on `index.html` if a *named* service changes significantly. `faq.html` repeats some treatment durations, the deposit/cancellation policy and the opening hours, so check it when any of those change.
