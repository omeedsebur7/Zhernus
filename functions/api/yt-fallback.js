/**
 * Cloudflare Pages Function: /api/yt-fallback
 * High-speed parallel YouTube stream resolver (for Error 101/150 blocked embeds & optional audio streams)
 * + CORS-safe byte-range stream proxy.
 * Dynamically discovers healthy Piped & Invidious nodes and races providers via Promise.any in <4s.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
};

const STATIC_PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi-libre.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.ducks.party',
  'https://pipedapi.drgns.space',
];

const STATIC_INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.privacyredirect.com',
];

let cachedDynamicNodes = {
  fetchedAt: 0,
  piped: [],
  invidious: [],
};

async function getHealthyInstances() {
  const now = Date.now();
  if (now - cachedDynamicNodes.fetchedAt < 300_000 && cachedDynamicNodes.piped.length > 0) {
    return {
      piped: [...new Set([...cachedDynamicNodes.piped, ...STATIC_PIPED_INSTANCES])].slice(0, 8),
      invidious: [...new Set([...cachedDynamicNodes.invidious, ...STATIC_INVIDIOUS_INSTANCES])].slice(0, 6),
    };
  }

  const [pipedDynamic, invDynamic] = await Promise.all([
    fetch('https://piped-instances.kavin.rocks/', { signal: AbortSignal.timeout(1800) })
      .then((r) => (r.ok ? r.json() : []))
      .then((arr) =>
        Array.isArray(arr)
          ? arr
              .filter((x) => typeof x?.api_url === 'string' && x.api_url.startsWith('https://'))
              .slice(0, 5)
              .map((x) => x.api_url.replace(/\/$/, ''))
          : []
      )
      .catch(() => []),
    fetch('https://api.invidious.io/instances.json?sort_by=health', {
      signal: AbortSignal.timeout(1800),
    })
      .then((r) => (r.ok ? r.json() : []))
      .then((arr) =>
        Array.isArray(arr)
          ? arr
              .filter(
                (entry) =>
                  Array.isArray(entry) &&
                  entry[1]?.type === 'https' &&
                  entry[1]?.api === true &&
                  typeof entry[1]?.uri === 'string'
              )
              .slice(0, 4)
              .map((entry) => entry[1].uri.replace(/\/$/, ''))
          : []
      )
      .catch(() => []),
  ]);

  cachedDynamicNodes = {
    fetchedAt: now,
    piped: pipedDynamic,
    invidious: invDynamic,
  };

  return {
    piped: [...new Set([...pipedDynamic, ...STATIC_PIPED_INSTANCES])].slice(0, 8),
    invidious: [...new Set([...invDynamic, ...STATIC_INVIDIOUS_INSTANCES])].slice(0, 6),
  };
}

export async function onRequest(context) {
  const { request } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const reqUrl = new URL(request.url);
  const proxyTarget = reqUrl.searchParams.get('proxy');

  if (proxyTarget) {
    return handleMediaProxy(request, proxyTarget);
  }

  const rawInput = reqUrl.searchParams.get('v') || reqUrl.searchParams.get('url') || '';
  const mode = reqUrl.searchParams.get('mode') || 'all';
  const videoId = extractVideoId(rawInput);

  if (!videoId) {
    return jsonResponse({ ok: false, error: 'ناسنامەی ڤیدیۆی یوتیوب نادروستە.' }, 400);
  }

  const { piped, invidious } = await getHealthyInstances();

  // Race InnerTube, Piped, and Invidious in parallel so fastest working node wins in <3.5s
  const tasks = [
    tryInnerTubeStreams(videoId, reqUrl.origin).then((res) => {
      if (!hasUsableStream(res, mode)) throw new Error('No InnerTube stream');
      return { provider: 'innertube', ...res };
    }),
    ...piped.map((base) =>
      tryPipedInstance(base, videoId, reqUrl.origin).then((res) => {
        if (!hasUsableStream(res, mode)) throw new Error('No Piped stream');
        return { provider: `piped:${new URL(base).hostname}`, ...res };
      })
    ),
    ...invidious.map((base) =>
      tryInvidiousInstance(base, videoId, reqUrl.origin).then((res) => {
        if (!hasUsableStream(res, mode)) throw new Error('No Invidious stream');
        return { provider: `invidious:${new URL(base).hostname}`, ...res };
      })
    ),
  ];

  try {
    const winner = await Promise.any(tasks);
    return jsonResponse({ ok: true, ...winner });
  } catch {
    return jsonResponse({
      ok: false,
      blocked: true,
      videoId,
      error: 'یوتیوب سەرجەم ڕێگە جێگرەوەکانی ستریمی بۆ ئەم ڤیدیۆیە سنووردار کردووە.',
    });
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function hasUsableStream(result, mode) {
  if (!result) return false;
  if (mode === 'audio') return Array.isArray(result.audioStreams) && result.audioStreams.length > 0;
  if (mode === 'video') {
    return (
      (Array.isArray(result.videoStreams) && result.videoStreams.length > 0) ||
      Boolean(result.hlsUrl)
    );
  }
  return (
    (Array.isArray(result.videoStreams) && result.videoStreams.length > 0) ||
    (Array.isArray(result.audioStreams) && result.audioStreams.length > 0) ||
    Boolean(result.hlsUrl)
  );
}

function wrapProxyUrl(origin, rawStreamUrl) {
  return `${origin}/api/yt-fallback?proxy=${encodeURIComponent(rawStreamUrl)}`;
}

async function tryPipedInstance(baseUrl, videoId, origin) {
  const res = await fetch(`${baseUrl}/streams/${videoId}`, {
    signal: AbortSignal.timeout(3800),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();

  const videoStreams = (Array.isArray(data.videoStreams) ? data.videoStreams : [])
    .filter((s) => s.url && s.videoOnly === false)
    .map((s) => ({
      quality: s.quality || `${s.height || 360}p`,
      height: Number(s.height || parseInt(s.quality, 10) || 360),
      mimeType: s.mimeType || 'video/mp4',
      url: s.url,
      proxiedUrl: wrapProxyUrl(origin, s.url),
    }))
    .sort((a, b) => b.height - a.height);

  const audioStreams = (Array.isArray(data.audioStreams) ? data.audioStreams : [])
    .filter((s) => s.url)
    .map((s) => ({
      bitrate: Number(s.bitrate || 64000),
      mimeType: s.mimeType || 'audio/mp4',
      url: s.url,
      proxiedUrl: wrapProxyUrl(origin, s.url),
    }))
    .sort((a, b) => a.bitrate - b.bitrate);

  return {
    videoId,
    title: data.title || `YouTube (${videoId})`,
    durationSec: Number(data.duration || 0),
    hlsUrl: data.hls || null,
    videoStreams,
    audioStreams,
  };
}

async function tryInvidiousInstance(baseUrl, videoId, origin) {
  const res = await fetch(`${baseUrl}/api/v1/videos/${videoId}?local=true`, {
    signal: AbortSignal.timeout(3800),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();

  const resolveUrl = (u) => (u.startsWith('http') ? u : `${baseUrl}${u}`);

  const videoStreams = (Array.isArray(data.formatStreams) ? data.formatStreams : [])
    .filter((s) => s.url)
    .map((s) => {
      const fullUrl = resolveUrl(s.url);
      const height = parseInt(s.qualityLabel || s.resolution || '360', 10) || 360;
      return {
        quality: s.qualityLabel || `${height}p`,
        height,
        mimeType: (s.type || 'video/mp4').split(';')[0],
        url: fullUrl,
        proxiedUrl: wrapProxyUrl(origin, fullUrl),
      };
    })
    .sort((a, b) => b.height - a.height);

  const audioStreams = (Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats : [])
    .filter((s) => s.url && /^audio\//i.test(s.type || ''))
    .map((s) => {
      const fullUrl = resolveUrl(s.url);
      return {
        bitrate: Number(s.bitrate || 64000),
        mimeType: (s.type || 'audio/mp4').split(';')[0],
        url: fullUrl,
        proxiedUrl: wrapProxyUrl(origin, fullUrl),
      };
    })
    .sort((a, b) => a.bitrate - b.bitrate);

  return {
    videoId,
    title: data.title || `YouTube (${videoId})`,
    durationSec: Number(data.lengthSeconds || 0),
    hlsUrl: null,
    videoStreams,
    audioStreams,
  };
}

async function tryInnerTubeStreams(videoId, origin) {
  const clients = [
    {
      clientId: '28',
      userAgent:
        'com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      context: {
        client: {
          clientName: 'ANDROID_VR',
          clientVersion: '1.61.48',
          androidSdkVersion: 32,
          osName: 'Android',
          osVersion: '12L',
          hl: 'en',
          gl: 'US',
        },
      },
    },
    {
      clientId: '5',
      userAgent: 'com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
      context: {
        client: {
          clientName: 'IOS',
          clientVersion: '19.45.4',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          osName: 'iPhone',
          osVersion: '18.1.0.22B83',
          hl: 'en',
          gl: 'US',
        },
      },
    },
  ];

  for (const c of clients) {
    try {
      const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        signal: AbortSignal.timeout(3400),
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': c.userAgent,
          'X-YouTube-Client-Name': c.clientId,
          'X-YouTube-Client-Version': c.context.client.clientVersion,
        },
        body: JSON.stringify({
          videoId,
          context: c.context,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const formats = Array.isArray(data?.streamingData?.formats) ? data.streamingData.formats : [];
      const adaptive = Array.isArray(data?.streamingData?.adaptiveFormats)
        ? data.streamingData.adaptiveFormats
        : [];

      const videoStreams = formats
        .filter((f) => f.url && f.audioQuality)
        .map((f) => ({
          quality: f.qualityLabel || `${f.height || 360}p`,
          height: Number(f.height || 360),
          mimeType: (f.mimeType || 'video/mp4').split(';')[0],
          url: f.url,
          proxiedUrl: wrapProxyUrl(origin, f.url),
        }))
        .sort((a, b) => b.height - a.height);

      const audioStreams = adaptive
        .filter((f) => f.url && /^audio\//i.test(f.mimeType || ''))
        .map((f) => ({
          bitrate: Number(f.bitrate || 64000),
          mimeType: (f.mimeType || 'audio/mp4').split(';')[0],
          url: f.url,
          proxiedUrl: wrapProxyUrl(origin, f.url),
        }))
        .sort((a, b) => a.bitrate - b.bitrate);

      if (videoStreams.length > 0 || audioStreams.length > 0) {
        return {
          videoId,
          title: data?.videoDetails?.title || `YouTube (${videoId})`,
          durationSec: Number(data?.videoDetails?.lengthSeconds || 0),
          hlsUrl: data?.streamingData?.hlsManifestUrl || null,
          videoStreams,
          audioStreams,
        };
      }
    } catch {
      // Try next client
    }
  }
  return null;
}

const BLOCKED_PRIVATE_HOST_REGEX =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])/i;

async function handleMediaProxy(request, targetUrlStr) {
  let targetUrl;
  try {
    targetUrl = new URL(targetUrlStr);
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid proxy target URL' }, 400);
  }

  if (targetUrl.protocol !== 'https:' || BLOCKED_PRIVATE_HOST_REGEX.test(targetUrl.hostname)) {
    return jsonResponse({ ok: false, error: 'Host not permitted by media proxy' }, 403);
  }

  // Only permit actual media stream paths / domains (googlevideo, videoplayback, manifest, or dynamic piped/invidious stream hosts)
  const isMediaPath =
    /\.googlevideo\.com$/i.test(targetUrl.hostname) ||
    targetUrl.pathname.includes('videoplayback') ||
    targetUrl.pathname.includes('/streams/') ||
    targetUrl.pathname.includes('/latest_version') ||
    /piped|invidious|nadeko|nerdvpn|kavin|coffee|adminforge|drgns|ducks|yewtu|privacyredirect/i.test(
      targetUrl.hostname
    );

  if (!isMediaPath) {
    return jsonResponse({ ok: false, error: 'Host not permitted by media proxy' }, 403);
  }

  const upstreamHeaders = new Headers({
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const range = request.headers.get('Range');
  if (range) {
    upstreamHeaders.set('Range', range);
  }

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
    });

    const resHeaders = new Headers(CORS_HEADERS);
    const passthroughHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
    for (const h of passthroughHeaders) {
      const val = upstream.headers.get(h);
      if (val) resHeaders.set(h, val);
    }
    if (!resHeaders.has('accept-ranges')) {
      resHeaders.set('accept-ranges', 'bytes');
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: resHeaders,
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Media stream proxy failed',
      },
      502
    );
  }
}

function extractVideoId(input) {
  const trimmed = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.includes('youtu.be')) {
      const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }
    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) return vParam;
    const pathMatch = parsed.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (pathMatch) return pathMatch[1];
  } catch {
    const regexMatch = trimmed.match(/(?:v=|\/)([A-Za-z0-9_-]{11})(?:[?&/#]|$)/);
    if (regexMatch) return regexMatch[1];
  }
  return null;
}
