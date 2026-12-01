/**
 * Cliffhanger 🇨🇦 - Lightweight Autocomplete Proxy
 * Compatible with Vercel Serverless Functions and local dev-server.
 *
 * Designed to pair with client-side debouncing:
 * - Performs a single lightweight TMDB search call (no per-title watch/providers fan-out).
 * - Returns concise suggestion objects with year, media type, and collision hints
 *   so users can distinguish titles with identical or similar names.
 * - Caches responses in-memory and via HTTP Cache-Control headers.
 */

const { DEMO_DATABASE, calculateRelevanceScore } = require('./search.js');

const autocompleteCache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60 * 4; // 4 hours
const MAX_CACHE_ENTRIES = 500;
const MAX_SUGGESTIONS = 7;
const MIN_QUERY_LENGTH = 2;

// In-memory rate limiting by IP (max 60 requests per 60 seconds)
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 60;

function isRateLimited(ip) {
  const now = Date.now();
  const timestamps = rateLimitMap.get(ip) || [];
  const recent = timestamps.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  recent.push(now);
  rateLimitMap.set(ip, recent);
  return recent.length > MAX_REQUESTS_PER_WINDOW;
}

function scoreSuggestion(item, query) {
  let score = calculateRelevanceScore(item, query);

  // Use popularity as a strong tie-breaker for partial/prefix autocomplete queries
  if (item.popularity) {
    score += Math.min(120, Math.log10(Math.max(1, item.popularity)) * 40);
  }
  if (item.vote_count && item.vote_count > 50) {
    score += 20;
  }

  return score;
}

function truncateHint(text, maxLen = 56) {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Normalizes and annotates suggestions so items sharing the same title
 * (and optionally same year/type) remain distinguishable.
 */
function formatSuggestions(items, query, limit = MAX_SUGGESTIONS) {
  const sorted = [...items]
    .sort((a, b) => scoreSuggestion(b, query) - scoreSuggestion(a, query))
    .slice(0, limit);

  // Detect collisions where title + year + media_type are identical
  const signatureCounts = new Map();
  for (const item of sorted) {
    const sig = `${(item.title || '').toLowerCase()}::${item.year || ''}::${item.media_type || ''}`;
    signatureCounts.set(sig, (signatureCounts.get(sig) || 0) + 1);
  }

  return sorted.map(item => {
    const sig = `${(item.title || '').toLowerCase()}::${item.year || ''}::${item.media_type || ''}`;
    const hasCollision = (signatureCounts.get(sig) || 0) > 1;
    const originalTitle = item.original_title && item.original_title !== item.title ? item.original_title : '';

    return {
      id: item.id,
      title: item.title,
      media_type: item.media_type,
      year: item.year || '',
      original_title: originalTitle,
      vote_average: item.vote_average ? String(item.vote_average) : null,
      hint: hasCollision ? (originalTitle ? `Original: ${originalTitle}` : truncateHint(item.overview)) : ''
    };
  });
}

async function handleAutocomplete(query, mediaFilter = 'all') {
  const trimmed = (query || '').trim();
  const normalizedFilter = ['movie', 'tv', 'all'].includes(mediaFilter) ? mediaFilter : 'all';
  const apiKey = process.env.TMDB_API_KEY;
  const hasApiKey = Boolean(apiKey && apiKey.trim() !== '');

  if (trimmed.length < MIN_QUERY_LENGTH) {
    return {
      suggestions: [],
      isDemo: !hasApiKey,
      source: hasApiKey ? 'tmdb_live' : 'demo_database'
    };
  }

  // Fallback to demo dataset when no TMDB_API_KEY is configured
  if (!hasApiKey) {
    const qLower = trimmed.toLowerCase();
    const filtered = DEMO_DATABASE.filter(item => {
      const matchesQuery = item.title.toLowerCase().includes(qLower);
      const matchesType = normalizedFilter === 'all' || item.media_type === normalizedFilter;
      return matchesQuery && matchesType;
    });

    return {
      suggestions: formatSuggestions(filtered, trimmed),
      isDemo: true,
      source: 'demo_database'
    };
  }

  // Lightweight live TMDB search (1 API call, no watch/providers fan-out)
  let searchEndpoint = '';
  if (normalizedFilter === 'movie') {
    searchEndpoint = `https://api.themoviedb.org/3/search/movie?api_key=${apiKey}&query=${encodeURIComponent(trimmed)}&include_adult=false&language=en-US&page=1`;
  } else if (normalizedFilter === 'tv') {
    searchEndpoint = `https://api.themoviedb.org/3/search/tv?api_key=${apiKey}&query=${encodeURIComponent(trimmed)}&include_adult=false&language=en-US&page=1`;
  } else {
    searchEndpoint = `https://api.themoviedb.org/3/search/multi?api_key=${apiKey}&query=${encodeURIComponent(trimmed)}&include_adult=false&language=en-US&page=1`;
  }

  const response = await fetch(searchEndpoint);
  if (!response.ok) {
    throw new Error(`TMDB error (${response.status}): ${response.statusText}`);
  }

  const data = await response.json();
  const rawItems = (data.results || [])
    .map(item => {
      const type = item.media_type || (normalizedFilter !== 'all' ? normalizedFilter : (item.title ? 'movie' : 'tv'));
      if (type !== 'movie' && type !== 'tv') return null;

      const title = item.title || item.name || '';
      if (!title) return null;

      const releaseDate = item.release_date || item.first_air_date || '';
      const year = releaseDate ? releaseDate.substring(0, 4) : '';
      const originalTitle = item.original_title || item.original_name || '';

      return {
        id: item.id,
        title,
        media_type: type,
        year,
        original_title: originalTitle,
        overview: item.overview || '',
        popularity: item.popularity || 0,
        vote_count: item.vote_count || 0,
        vote_average: item.vote_average ? item.vote_average.toFixed(1) : null
      };
    })
    .filter(Boolean);

  return {
    suggestions: formatSuggestions(rawItems, trimmed),
    isDemo: false,
    source: 'tmdb_live'
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
  if (isRateLimited(clientIp)) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Too many autocomplete requests. Please wait a moment.' }));
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const query = (url.searchParams.get('q') || req.query?.q || '').trim();
  const mediaFilter = (url.searchParams.get('type') || req.query?.type || 'all').toLowerCase();

  if (!query) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Search query parameter "q" is required.' }));
    return;
  }

  const cacheKey = `${query.toLowerCase()}::${mediaFilter}`;
  const cached = autocompleteCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    res.setHeader('X-Cache', 'HIT');
    res.end(JSON.stringify(cached.data));
    return;
  }

  try {
    const data = await handleAutocomplete(query, mediaFilter);

    if (autocompleteCache.size >= MAX_CACHE_ENTRIES) {
      autocompleteCache.clear();
    }
    autocompleteCache.set(cacheKey, {
      data,
      timestamp: Date.now()
    });

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    res.setHeader('X-Cache', 'MISS');
    res.end(JSON.stringify(data));
  } catch (error) {
    console.error('Autocomplete proxy error:', error);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: error.message || 'Failed to retrieve autocomplete suggestions.' }));
  }
};

module.exports.handleAutocomplete = handleAutocomplete;
module.exports.formatSuggestions = formatSuggestions;
module.exports.MIN_QUERY_LENGTH = MIN_QUERY_LENGTH;
