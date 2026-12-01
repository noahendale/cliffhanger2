/**
 * Cliffhanger Unit Tests
 * Runs with Node.js built-in test runner: `node --test`
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  debounce,
  formatSuggestionTitle,
  fetchSuggestions,
  prioritizePreferredItem,
  calculateRelevanceScore,
  sortResults,
  searchDemoData,
  getStreamingServiceDirectUrl,
  escapeHtml,
  DEMO_DATABASE,
  CANADIAN_PROVIDER_DIRECT_LINKS
} = require('../client.js');
const apiSearch = require('../api/search.js');
const apiAutocomplete = require('../api/autocomplete.js');

describe('HTML Escaping & Security', () => {
  it('escapes dangerous HTML characters to prevent XSS', () => {
    assert.equal(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    assert.equal(escapeHtml("Tom & Jerry's"), 'Tom &amp; Jerry&#039;s');
  });

  it('handles empty or null values gracefully', () => {
    assert.equal(escapeHtml(''), '');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
  });
});

describe('Relevance & Ordering Algorithm', () => {
  it('ranks exact title matches higher than partial substring matches', () => {
    const exact = { title: 'Severance', ca_providers: { flatrate: [] }, vote_average: 8.0 };
    const partial = { title: 'Severance: Behind The Scenes', ca_providers: { flatrate: [] }, vote_average: 8.0 };

    const scoreExact = calculateRelevanceScore(exact, 'severance');
    const scorePartial = calculateRelevanceScore(partial, 'severance');

    assert.ok(scoreExact > scorePartial, `Expected exact match score (${scoreExact}) > partial (${scorePartial})`);
  });

  it('boosts titles that are currently streaming on subscription in Canada', () => {
    const streamingInCanada = {
      title: 'Sample Show A',
      ca_providers: {
        flatrate: [{ provider_name: 'Crave' }]
      },
      vote_average: 7.0
    };

    const notStreamingInCanada = {
      title: 'Sample Show B',
      ca_providers: {
        flatrate: []
      },
      vote_average: 7.0
    };

    const scoreStream = calculateRelevanceScore(streamingInCanada, 'Sample');
    const scoreNoStream = calculateRelevanceScore(notStreamingInCanada, 'Sample');

    assert.ok(scoreStream > scoreNoStream, 'Titles streamable on subscription in Canada should rank higher');
  });

  it('sorts an array of results with streamable exact matches at the very top', () => {
    const items = [
      { id: 1, title: 'Severance Discussion', ca_providers: { flatrate: [] }, vote_average: 7.0 },
      { id: 2, title: 'Severance', ca_providers: { flatrate: [{ provider_name: 'Apple TV Plus' }] }, vote_average: 8.4 },
      { id: 3, title: 'The Making of Severance', ca_providers: { flatrate: [] }, vote_average: 6.5 }
    ];

    const sorted = sortResults(items, 'severance');
    assert.equal(sorted[0].id, 2, 'Exact streamable title must be first');
  });
});

describe('Demo Dataset & Search Functionality', () => {
  it('finds "Severance" and confirms it is on Apple TV Plus in Canada', () => {
    const results = searchDemoData('severance', 'all');
    assert.ok(results.length >= 1, 'Should find at least 1 result for Severance');
    const severance = results[0];
    assert.equal(severance.title, 'Severance');
    assert.equal(severance.media_type, 'tv');
    assert.ok(severance.ca_providers.flatrate.some(p => p.provider_name === 'Apple TV Plus'));
  });

  it('filters results by media type correctly (movies only vs tv only)', () => {
    const tvResults = searchDemoData('Dune', 'tv');
    assert.equal(tvResults.length, 0, 'Dune is a movie in our demo dataset, not a TV show');

    const movieResults = searchDemoData('Dune', 'movie');
    assert.ok(movieResults.length >= 1, 'Should find Dune under movie filter');
    assert.equal(movieResults[0].title, 'Dune: Part Two');
  });

  it('handles case-insensitivity seamlessly', () => {
    const lower = searchDemoData("schitt's creek", 'all');
    const upper = searchDemoData("SCHITT'S CREEK", 'all');
    assert.equal(lower.length, upper.length);
    assert.equal(lower[0].title, "Schitt's Creek");
  });
});

describe('Canadian Streaming Platform Links', () => {
  it('generates direct search link for Crave in Canada', () => {
    const craveUrl = getStreamingServiceDirectUrl('Crave', 'The Last of Us', 'https://justwatch.com/ca/dummy');
    assert.equal(craveUrl, 'https://www.crave.ca/en/search?q=The%20Last%20of%20Us');
  });

  it('generates direct search link for Netflix in Canada', () => {
    const netflixUrl = getStreamingServiceDirectUrl('Netflix', 'Stranger Things', 'https://justwatch.com/ca/dummy');
    assert.equal(netflixUrl, 'https://www.netflix.com/search?q=Stranger%20Things');
  });

  it('generates direct search link for Disney Plus in Canada', () => {
    const disneyUrl = getStreamingServiceDirectUrl('Disney Plus', 'The Bear', 'https://justwatch.com/ca/dummy');
    assert.equal(disneyUrl, 'https://www.disneyplus.com/search?q=The%20Bear');
  });

  it('falls back to JustWatch Canada URL when provider is not in direct list', () => {
    const fallbackUrl = getStreamingServiceDirectUrl('Criterion Channel', 'Seven Samurai', 'https://www.justwatch.com/ca/movie/seven-samurai');
    assert.equal(fallbackUrl, 'https://www.justwatch.com/ca/movie/seven-samurai');
  });
});

describe('Serverless Backend Proxy (Option 1)', () => {
  it('handles search and returns structured results with Canadian availability', async () => {
    const data = await apiSearch.handleSearch('Severance', 'all');
    assert.ok(data.results, 'Response must have results array');
    assert.ok(data.results.length >= 1);
    assert.equal(data.results[0].title, 'Severance');
    assert.ok(data.results[0].ca_providers.flatrate.length > 0);
  });

  it('filters by media type in backend proxy (movie vs tv)', async () => {
    const tvData = await apiSearch.handleSearch('Dune', 'tv');
    assert.equal(tvData.results.length, 0);

    const movieData = await apiSearch.handleSearch('Dune', 'movie');
    assert.ok(movieData.results.length >= 1);
    assert.equal(movieData.results[0].title, 'Dune: Part Two');
  });
});

describe('Autocomplete Client Utilities & Fallback', () => {
  it('debounces rapid calls into a single invocation and supports cancel()', async () => {
    let calls = 0;
    let lastArg = null;
    const debounced = debounce((val) => {
      calls += 1;
      lastArg = val;
    }, 30);

    debounced('d');
    debounced('du');
    debounced('dun');
    debounced('dune');

    assert.equal(calls, 0, 'Should not fire immediately');
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(calls, 1, 'Should coalesce rapid calls into 1 invocation');
    assert.equal(lastArg, 'dune');

    debounced('cancelled');
    debounced.cancel();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(calls, 1, 'Cancelled call should not execute');
  });

  it('formats suggestion titles with release year when available', () => {
    assert.equal(formatSuggestionTitle({ title: 'Dune', year: '2021' }), 'Dune (2021)');
    assert.equal(formatSuggestionTitle({ title: 'Dune', year: '' }), 'Dune');
    assert.equal(formatSuggestionTitle({ title: 'The Bear' }), 'The Bear');
  });

  it('skips queries shorter than 2 characters and falls back to demo data when fetch fails', async () => {
    const shortResults = await fetchSuggestions('d', 'all', { cache: new Map() });
    assert.deepEqual(shortResults, []);

    const originalFetch = global.fetch;
    global.fetch = async () => {
      throw new Error('Network offline');
    };

    try {
      const suggestions = await fetchSuggestions('Sev', 'all', { cache: new Map() });
      assert.ok(suggestions.length >= 1);
      assert.equal(suggestions[0].title, 'Severance');
      assert.equal(suggestions[0].year, '2022');
      assert.equal(suggestions[0].media_type, 'tv');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('caches autocomplete responses to avoid duplicate API requests', async () => {
    const originalFetch = global.fetch;
    let fetchCount = 0;
    const cache = new Map();

    global.fetch = async () => {
      fetchCount += 1;
      return {
        ok: true,
        json: async () => ({
          suggestions: [{ id: 438631, title: 'Dune', media_type: 'movie', year: '2021' }],
          isDemo: false
        })
      };
    };

    try {
      const first = await fetchSuggestions('Dune', 'all', { cache });
      const second = await fetchSuggestions('dune', 'all', { cache });
      assert.equal(fetchCount, 1, 'Repeated query should hit client cache');
      assert.equal(first[0].year, '2021');
      assert.equal(second[0].title, 'Dune');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('prioritizes selected preferredId when disambiguating identical titles', () => {
    const items = [
      { id: 438631, title: 'Dune', year: '2021' },
      { id: 841, title: 'Dune', year: '1984' }
    ];
    const prioritized = prioritizePreferredItem(items, 841);
    assert.equal(prioritized[0].id, 841);
    assert.equal(prioritized[0].year, '1984');
  });
});

describe('Serverless Autocomplete Endpoint (/api/autocomplete)', () => {
  it('returns demo suggestions with year and media_type, respecting media filter', async () => {
    const tvData = await apiAutocomplete.handleAutocomplete('Dune', 'tv');
    assert.equal(tvData.suggestions.length, 0);

    const movieData = await apiAutocomplete.handleAutocomplete('Dune', 'movie');
    assert.ok(movieData.suggestions.length >= 1);
    assert.equal(movieData.suggestions[0].title, 'Dune: Part Two');
    assert.equal(movieData.suggestions[0].year, '2024');
    assert.equal(movieData.suggestions[0].media_type, 'movie');
  });

  it('returns empty suggestions for queries shorter than 2 characters', async () => {
    const data = await apiAutocomplete.handleAutocomplete('S', 'all');
    assert.deepEqual(data.suggestions, []);
  });

  it('adds distinguishing hints when items share the same title, year, and media_type', () => {
    const formatted = apiAutocomplete.formatSuggestions([
      {
        id: 1,
        title: 'Pinocchio',
        media_type: 'movie',
        year: '2022',
        original_title: '',
        overview: 'Guillermo del Toro dark stop-motion musical adaptation in Fascist Italy.',
        popularity: 50,
        vote_average: '8.1'
      },
      {
        id: 2,
        title: 'Pinocchio',
        media_type: 'movie',
        year: '2022',
        original_title: '',
        overview: 'Live-action Disney musical retelling starring Tom Hanks as Geppetto.',
        popularity: 45,
        vote_average: '6.6'
      }
    ], 'Pinocchio');

    assert.equal(formatted.length, 2);
    assert.ok(formatted[0].hint.length > 0, 'First colliding item should have a disambiguating hint');
    assert.ok(formatted[1].hint.length > 0, 'Second colliding item should have a disambiguating hint');
    assert.notEqual(formatted[0].hint, formatted[1].hint);
  });

  it('serves HTTP GET requests with caching and validates missing query parameter', async () => {
    const createMockRes = () => {
      const headers = {};
      let body = '';
      return {
        statusCode: 200,
        headers,
        setHeader(k, v) { headers[k.toLowerCase()] = v; },
        end(chunk) { if (chunk) body += chunk; },
        json() { return JSON.parse(body); }
      };
    };

    const badRes = createMockRes();
    await apiAutocomplete({ method: 'GET', url: '/api/autocomplete', headers: { host: 'localhost' } }, badRes);
    assert.equal(badRes.statusCode, 400);

    const missRes = createMockRes();
    await apiAutocomplete({ method: 'GET', url: '/api/autocomplete?q=sev&type=tv', headers: { host: 'localhost' } }, missRes);
    assert.equal(missRes.statusCode, 200);
    assert.equal(missRes.headers['x-cache'], 'MISS');
    assert.equal(missRes.json().suggestions[0].title, 'Severance');
    assert.equal(missRes.json().suggestions[0].year, '2022');

    const hitRes = createMockRes();
    await apiAutocomplete({ method: 'GET', url: '/api/autocomplete?q=sev&type=tv', headers: { host: 'localhost' } }, hitRes);
    assert.equal(hitRes.statusCode, 200);
    assert.equal(hitRes.headers['x-cache'], 'HIT');
  });
});
