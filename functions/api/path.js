export async function onRequest(context) {
  const { request, env, params } = context;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  if (!env.PELICAN_API_KEY) {
    return new Response(JSON.stringify({ error: "Missing PELICAN_API_KEY" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  // /api -> https://vpsnat.com
  // /api/items/232 -> https://vpsnat.com
  const subPath = params.path ? `/${params.path.join("/")}` : "";
  const targetUrl = `https://vpsnat.com{subPath}`;

  // Cloudflare 边缘缓存（60秒）
  const cache = caches.default;
  const cacheKey = new Request(targetUrl, { method: "GET" });
  const cachedResponse = await cache.match(cacheKey);
  if (cachedResponse) {
    return cachedResponse;
  }

  const upstreamHeaders = new Headers({
    "Authorization": `Bearer ${env.PELICAN_API_KEY}`,
    "Accept": "application/json",
  });

  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch) {
    upstreamHeaders.set("If-None-Match", ifNoneMatch);
  }

  const upstreamRes = await fetch(targetUrl, {
    method: request.method,
    headers: upstreamHeaders,
  });

  const responseHeaders = new Headers(upstreamRes.headers);
  responseHeaders.delete("Set-Cookie");
  responseHeaders.set("Cache-Control", "public, max-age=60, s-maxage=60");

  const response = new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: responseHeaders,
  });

  if (upstreamRes.status === 200 && request.method === "GET") {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}
