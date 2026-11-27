// Worker entry point for Workers Builds (git-connected deploy of this repo).
// Handles /api/contact, /api/google-reviews and /api/instagram itself; everything else falls
// through to the static assets binding (the plain HTML/CSS/JS site).

const PLACE_ID = "ChIJPUUzaPCve0gRNIxGLjYTn_4"; // Maple Garden Skincare, Meditation & Wellbeing
const CACHE_SECONDS = 3600; // reviews change rarely; avoids burning API quota per visitor

// Behold's free tier only refreshes its copy of the feed once a day, so a long
// edge cache costs no freshness. It also decouples Behold's monthly view quota
// from our traffic: the Worker fetches a few times a day regardless of visitors.
const INSTAGRAM_CACHE_SECONDS = 21600; // 6 hours

// Google Apps Script web app that appends contact enquiries to the Sheet and
// emails Andrea (source: google-apps-script.gs). This URL used to sit in
// contact.html, so spam bots have it and post to it directly. The script now
// refuses anything without CONTACT_FORM_SECRET, which only this Worker holds,
// so every enquiry has to come through /api/contact and pass Turnstile first.
const APPS_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbxH6djVr_KEB7ImtuMimp7PTrhGvmfgdL4LAFiNVX00KxjeKawfoggqAPgr5vUrMr5m/exec";
const CONTACT_FIELDS = ["Name", "Email", "Phone", "Gender", "Treatment", "Message"];
const MAX_FIELD_LENGTH = 5000;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/contact" && request.method === "POST") {
      return handleContact(request, env);
    }

    if (url.pathname === "/api/google-reviews" && request.method === "GET") {
      return handleGoogleReviews(request, env, ctx);
    }

    if (url.pathname === "/api/instagram" && request.method === "GET") {
      return handleInstagram(request, env, ctx);
    }

    return env.ASSETS.fetch(request);
  }
};

async function handleContact(request, env) {
  // contact.html's script asks for JSON. A plain form POST (JavaScript off) is
  // sent back to the contact page instead, which shows the thank-you or error.
  const wantsJson = (request.headers.get("Accept") || "").includes("application/json");
  const reply = (ok, status) =>
    wantsJson
      ? new Response(JSON.stringify({ ok }), {
          status,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
        })
      : Response.redirect(new URL(ok ? "/contact?sent=1" : "/contact?error=1", request.url).toString(), 303);

  let form;
  try {
    form = await request.formData();
  } catch {
    return reply(false, 400);
  }

  // Honeypot filled in: report success so the bot has no reason to retry.
  if (form.get("_honey")) return reply(true, 200);

  if (!env.TURNSTILE_SECRET_KEY || !env.CONTACT_FORM_SECRET) {
    console.error("Contact form: TURNSTILE_SECRET_KEY or CONTACT_FORM_SECRET is not configured");
    return reply(false, 500);
  }

  if (!(await verifyTurnstile(form.get("cf-turnstile-response"), request, env))) {
    return reply(false, 403);
  }

  const fields = new URLSearchParams();
  for (const name of CONTACT_FIELDS) {
    fields.set(name, String(form.get(name) || "").trim().slice(0, MAX_FIELD_LENGTH));
  }
  if (!fields.get("Name") || !fields.get("Email") || !fields.get("Message")) {
    return reply(false, 400);
  }
  fields.set("_secret", env.CONTACT_FORM_SECRET);

  // Apps Script can't set HTTP status codes, so it answers with the body "ok"
  // on success. Anything else (a wrong secret, a script error page) counts as
  // a failure, so the visitor sees the error message instead of a false
  // "thank you" for an enquiry that was never saved.
  let saved = false;
  try {
    const res = await fetch(APPS_SCRIPT_URL, { method: "POST", body: fields });
    saved = res.ok && (await res.text()).trim() === "ok";
  } catch (err) {
    console.error("Contact form: Apps Script request failed", err);
  }
  if (!saved) {
    console.error("Contact form: Apps Script did not confirm the enquiry was saved");
    return reply(false, 502);
  }

  return reply(true, 200);
}

async function verifyTurnstile(token, request, env) {
  if (!token) return false;

  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: String(token) });
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) body.set("remoteip", ip);

  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body
    });
    const outcome = await res.json();
    if (!outcome.success) console.warn("Contact form: Turnstile rejected", outcome["error-codes"]);
    return outcome.success === true;
  } catch (err) {
    console.error("Contact form: Turnstile verification failed", err);
    return false;
  }
}

async function handleGoogleReviews(request, env, ctx) {
  const cache = caches.default;
  const cacheKey = new Request(request.url, request);

  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const apiKey = env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: "GOOGLE_PLACES_API_KEY not configured" }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }

  const placesRes = await fetch("https://places.googleapis.com/v1/places/" + PLACE_ID, {
    headers: {
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "rating,userRatingCount,reviews,googleMapsUri"
    }
  });

  if (!placesRes.ok) {
    return new Response(JSON.stringify({ error: "Places API request failed" }), {
      status: placesRes.status,
      headers: { "Content-Type": "application/json" }
    });
  }

  const data = await placesRes.json();

  const response = new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=" + CACHE_SECONDS
    }
  });

  ctx.waitUntil(cache.put(cacheKey, response.clone()));

  return response;
}

async function handleInstagram(request, env, ctx) {
  const cache = caches.default;
  const cacheKey = new Request(request.url, request);

  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  // Accepts either the bare feed ID or the full https://feeds.behold.so/<ID>
  // URL Behold displays; the ID is the last path segment either way.
  const feedId = (env.BEHOLD_FEED_ID || "")
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .pop();
  if (!feedId) {
    return new Response(JSON.stringify({ error: "BEHOLD_FEED_ID not configured" }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }

  const beholdRes = await fetch("https://feeds.behold.so/" + feedId);

  if (!beholdRes.ok) {
    return new Response(JSON.stringify({ error: "Behold feed request failed" }), {
      status: beholdRes.status,
      headers: { "Content-Type": "application/json" }
    });
  }

  const data = await beholdRes.json();

  const response = new Response(JSON.stringify(trimFeed(data)), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=" + INSTAGRAM_CACHE_SECONDS
    }
  });

  ctx.waitUntil(cache.put(cacheKey, response.clone()));

  return response;
}

// Keep only the fields the carousel renders, so the browser payload stays small.
function trimFeed(data) {
  const posts = Array.isArray(data.posts) ? data.posts : [];

  return {
    username: data.username || null,
    posts: posts.map((post) => {
      const sizes = post.sizes || {};
      // Behold re-hosts the sizes images (stills of the cover frame for video
      // posts too), so unlike Instagram's own signed mediaUrl and thumbnailUrl
      // they don't expire out from under our 6-hour cache.
      const isVideo = post.mediaType === "VIDEO" || post.isReel;
      const fromSizes = pickSize(sizes, ["medium", "large", "small", "full"]);
      return {
        permalink: post.permalink || null,
        // prunedCaption drops the hashtag block, which reads better as body copy.
        caption: post.prunedCaption || post.caption || "",
        timestamp: post.timestamp || null,
        mediaType: post.mediaType || "IMAGE",
        isReel: Boolean(post.isReel),
        altText: post.altText || "",
        image: fromSizes || post.thumbnailUrl || (isVideo ? null : post.mediaUrl) || null,
        imageSmall: pickSize(sizes, ["small", "medium"]),
        // For video posts mediaUrl is the MP4 on Instagram's CDN. It is signed
        // and expires roughly a day and a half after Behold fetches it, but
        // Behold refreshes daily, so it outlives our cache in normal running;
        // the carousel falls back to the still image if it ever fails to load.
        video: isVideo ? post.mediaUrl || null : null
      };
    })
  };
}

function pickSize(sizes, order) {
  for (const key of order) {
    if (sizes[key] && sizes[key].mediaUrl) return sizes[key].mediaUrl;
  }
  return null;
}
