const UPSTREAM_BASE = "https://ai.vpsnat.com/api/v1/public/pelican-showcase";
const ALLOWED_ITEM_PATH_RE = /^\/items\/\d+$/;

function normalizeEtag(etag) {
  if (!etag) return "";
  return etag.trim().replace(/^W\//i, "");
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  if (ifNoneMatch.trim() === "*") return true;
  const target = normalizeEtag(etag);
  return ifNoneMatch
    .split(",")
    .map((part) => normalizeEtag(part))
    .includes(target);
}

function buildResponseHeaders(upstreamHeaders, cacheControl) {
  const headers = new Headers();
  const passthrough = ["content-type", "etag", "last-modified", "retry-after"];
  for (const key of passthrough) {
    const val = upstreamHeaders.get(key);
    if (val !== null) {
      headers.set(key, val);
    }
  }
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json; charset=utf-8");
  }
  if (cacheControl) {
    headers.set("cache-control", cacheControl);
  }
  headers.set("x-content-type-options", "nosniff");
  return headers;
}

export async function onRequest(context) {
  const { request, env, params } = context;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
      status: 405,
      headers: {
        "content-type": "application/json; charset=utf-8",
        allow: "GET, HEAD",
      },
    });
  }

  if (!env.PELICAN_API_KEY) {
    return new Response(JSON.stringify({ error: "Missing PELICAN_API_KEY" }), {
      status: 500,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  const rawParts = Array.isArray(params?.path)
    ? params.path.filter(Boolean)
    : params?.path
      ? [params.path]
      : [];
  const subPath = rawParts.length > 0 ? `/${rawParts.join("/")}` : "";

  if (subPath !== "" && !ALLOWED_ITEM_PATH_RE.test(subPath)) {
    return new Response(JSON.stringify({ error: "Not Found" }), {
      status: 404,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  const isItem = subPath !== "";
  const cacheControl = isItem
    ? "public, max-age=300, s-maxage=300"
    : "public, max-age=60, s-maxage=60";

  const targetUrl = `${UPSTREAM_BASE}${subPath}`;
  const ifNoneMatch = request.headers.get("If-None-Match");

  // Cloudflare 边缘缓存（清单 60s，作品正文 300s）
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(targetUrl, { method: "GET" });

  if (cache) {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      const cachedEtag = cachedResponse.headers.get("ETag");
      if (ifNoneMatch && cachedEtag && etagMatches(ifNoneMatch, cachedEtag)) {
        return new Response(null, {
          status: 304,
          headers: buildResponseHeaders(cachedResponse.headers, cacheControl),
        });
      }
      if (request.method === "HEAD") {
        return new Response(null, {
          status: cachedResponse.status,
          headers: buildResponseHeaders(cachedResponse.headers, cacheControl),
        });
      }
      return cachedResponse;
    }
  }

  const upstreamHeaders = new Headers({
    Authorization: `Bearer ${env.PELICAN_API_KEY}`,
    Accept: "application/json",
  });

  if (ifNoneMatch) {
    upstreamHeaders.set("If-None-Match", ifNoneMatch);
  }

  let upstreamRes;
  try {
    upstreamRes = await fetch(targetUrl, {
      method: request.method,
      headers: upstreamHeaders,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Upstream request failed", detail: err.message }),
      {
        status: 502,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        },
      }
    );
  }

  const shouldCache = upstreamRes.status === 200;
  const responseHeaders = buildResponseHeaders(
    upstreamRes.headers,
    shouldCache || upstreamRes.status === 304 ? cacheControl : "no-store"
  );

  const body =
    request.method === "HEAD" || upstreamRes.status === 304
      ? null
      : upstreamRes.body;

  const response = new Response(body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: responseHeaders,
  });

  if (cache && shouldCache && request.method === "GET") {
    const putPromise = cache.put(cacheKey, response.clone());
    if (typeof context.waitUntil === "function") {
      context.waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }

  return response;
}
