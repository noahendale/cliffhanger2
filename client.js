/**
 * Cliffhanger 🇨🇦 - Where to Watch Movies & TV in Canada
 * WCAG 2.1 AA Compliant Client-side Application
 *
 * Architecture:
 * - Queries lightweight backend proxy at `/api/autocomplete` (debounced) and `/api/search`.
 * - No user-facing API keys required on mobile or desktop.
 * - Automatic offline fallback to built-in Canadian Demo dataset.
 */

import { TMDB_IMAGE_BASE, TMDB_LOGO_BASE, STORAGE_KEY_THEME, CANADIAN_PROVIDER_DIRECT_LINKS, DEMO_DATABASE } from './constants.js';

const AUTOCOMPLETE_DEBOUNCE_MS = 300;
const MIN_AUTOCOMPLETE_LENGTH = 2;
const MAX_AUTOCOMPLETE_RESULTS = 7;

// ---------------------------------------------------------------------------
// Utilities (Debounce & Formatting)
// ---------------------------------------------------------------------------
function debounce(fn, wait = AUTOCOMPLETE_DEBOUNCE_MS) {
  let timeoutId = null;

  function debounced(...args) {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
      timeoutId = null;
      fn.apply(this, args);
    }, wait);
  }

  debounced.cancel = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  return debounced;
}

function getMediaTypeLabel(mediaType) {
  return mediaType === 'movie' ? 'Movie' : 'TV Series';
}

function formatSuggestionTitle(item) {
  if (!item || !item.title) return '';
  return item.year ? `${item.title} (${item.year})` : item.title;
}

// ---------------------------------------------------------------------------
// Relevance & Canadian Availability Sorting
// ---------------------------------------------------------------------------
function calculateRelevanceScore(item, query) {
  const q = (query || '').trim().toLowerCase();
  const t = (item.title || '').trim().toLowerCase();
  let score = 0;

  // 1. Title match quality
  if (t === q) {
    score += 1000;
  } else if (t.startsWith(q)) {
    score += 500;
  } else if (t.includes(` ${q} `) || t.startsWith(`${q}:`) || t.startsWith(`${q} `) || t.endsWith(` ${q}`)) {
    score += 250;
  } else if (t.includes(q)) {
    score += 100;
  }

  // 2. Canadian Subscription Streaming Availability Boost
  const hasSubscription = item.ca_providers?.flatrate && item.ca_providers.flatrate.length > 0;
  if (hasSubscription) {
    score += 200;
  } else if (item.ca_providers?.rent?.length || item.ca_providers?.buy?.length) {
    score += 50;
  }

  // 3. User Rating / Popularity as tie-breaker
  if (item.vote_average) {
    score += Math.min(50, parseFloat(item.vote_average) * 5);
  }

  return score;
}

function sortResults(items, query) {
  return [...items].sort((a, b) => {
    const scoreA = calculateRelevanceScore(a, query);
    const scoreB = calculateRelevanceScore(b, query);
    return scoreB - scoreA;
  });
}

function searchDemoData(query, filter) {
  const qLower = query.toLowerCase().trim();
  const filtered = DEMO_DATABASE.filter(item => {
    const matchesQuery = item.title.toLowerCase().includes(qLower) || qLower.includes(item.title.toLowerCase());
    const matchesType = filter === 'all' || item.media_type === filter;
    return matchesQuery && matchesType;
  });

  return sortResults(filtered, query);
}

// ---------------------------------------------------------------------------
// DOM Elements (Safely initialized in browser environments)
// ---------------------------------------------------------------------------
const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
const htmlRoot = isBrowser ? document.documentElement : null;
const themeRadios = isBrowser ? document.querySelectorAll('input[name="theme"]') : [];
const searchForm = isBrowser ? document.getElementById('search-form') : null;
const searchInput = isBrowser ? document.getElementById('search-input') : null;
const autocompleteList = isBrowser ? document.getElementById('autocomplete-list') : null;
const clearSearchBtn = isBrowser ? document.getElementById('clear-search-btn') : null;
const searchSubmitBtn = isBrowser ? document.getElementById('search-submit-btn') : null;
const searchSpinner = searchSubmitBtn ? searchSubmitBtn.querySelector('.spinner') : null;
const searchBtnText = searchSubmitBtn ? searchSubmitBtn.querySelector('.btn-text') : null;
const mediaTypeRadios = isBrowser ? document.querySelectorAll('input[name="mediaType"]') : [];
const statusLiveRegion = isBrowser ? document.getElementById('status-live-region') : null;
const resultsSection = isBrowser ? document.getElementById('results-section') : null;
const resultsContainer = isBrowser ? document.getElementById('results-container') : null;
const resultsCount = isBrowser ? document.getElementById('results-count') : null;
const stateMessage = isBrowser ? document.getElementById('state-message') : null;
const quickTags = isBrowser ? document.querySelectorAll('.tag-btn') : [];
const backendStatusBadge = isBrowser ? document.getElementById('backend-status-badge') : null;
const backendStatusText = isBrowser ? document.getElementById('backend-status-text') : null;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let activeTheme = (isBrowser && window.localStorage) ? (localStorage.getItem(STORAGE_KEY_THEME) || 'system') : 'system';
let isSearching = false;
let activeSuggestionIndex = -1;
let currentSuggestions = [];
let autocompleteController = null;
const suggestionCache = new Map();

// ---------------------------------------------------------------------------
// Accessibility Live Region Announcement Helper
// ---------------------------------------------------------------------------
function announceStatus(message) {
  if (!statusLiveRegion) return;
  statusLiveRegion.textContent = '';
  window.setTimeout(() => {
    statusLiveRegion.textContent = message;
  }, 50);
}

// ---------------------------------------------------------------------------
// Theme Management (Light, Dark, System)
// ---------------------------------------------------------------------------
function applyTheme(theme) {
  activeTheme = theme;
  if (isBrowser && window.localStorage) {
    localStorage.setItem(STORAGE_KEY_THEME, theme);
  }
  if (htmlRoot) {
    htmlRoot.setAttribute('data-theme', theme);
  }

  themeRadios.forEach(radio => {
    radio.checked = radio.value === theme;
  });
}

function initTheme() {
  applyTheme(activeTheme);

  themeRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
      if (e.target.checked) {
        applyTheme(e.target.value);
        announceStatus(`Color theme changed to ${e.target.value}`);
      }
    });
  });

  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQuery.addEventListener('change', () => {
    if (activeTheme === 'system' && htmlRoot) {
      htmlRoot.setAttribute('data-theme', 'system');
    }
  });
}

// ---------------------------------------------------------------------------
// Backend Status Badge
// ---------------------------------------------------------------------------
function updateBackendStatusUI(isDemo) {
  if (!backendStatusBadge || !backendStatusText) return;
  if (isDemo) {
    backendStatusBadge.className = 'badge badge-demo';
    backendStatusText.textContent = 'Demo Mode (Add TMDB_API_KEY)';
    backendStatusBadge.title = 'Running on Canadian sample dataset. Set TMDB_API_KEY in host environment for all titles.';
  } else {
    backendStatusBadge.className = 'badge badge-active';
    backendStatusText.textContent = 'Canada Live';
    backendStatusBadge.title = 'Connected to live Canadian streaming availability service.';
  }
}

// ---------------------------------------------------------------------------
// Autocomplete Suggestions (Debounced + Disambiguated)
// ---------------------------------------------------------------------------
async function fetchSuggestions(query, mediaFilter = 'all', { signal, cache = suggestionCache } = {}) {
  const trimmed = (query || '').trim();
  if (trimmed.length < MIN_AUTOCOMPLETE_LENGTH) {
    return [];
  }

  const cacheKey = `${trimmed.toLowerCase()}::${mediaFilter}`;
  if (cache && cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }

  let suggestions = [];
  try {
    const url = `/api/autocomplete?q=${encodeURIComponent(trimmed)}&type=${encodeURIComponent(mediaFilter)}`;
    const response = await fetch(url, signal ? { signal } : undefined);
    if (response.ok) {
      const payload = await response.json();
      suggestions = payload.suggestions || [];
      if (isBrowser) {
        updateBackendStatusUI(Boolean(payload.isDemo));
      }
    } else {
      throw new Error(`API returned HTTP ${response.status}`);
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw err;
    }
    // Offline / file:// fallback using local demo dataset
    suggestions = searchDemoData(trimmed, mediaFilter)
      .slice(0, MAX_AUTOCOMPLETE_RESULTS)
      .map(item => ({
        id: item.id,
        title: item.title,
        media_type: item.media_type,
        year: item.year || '',
        original_title: '',
        vote_average: item.vote_average ? String(item.vote_average) : null,
        hint: ''
      }));
  }

  if (cache) {
    if (cache.size >= 100) {
      cache.clear();
    }
    cache.set(cacheKey, suggestions);
  }

  return suggestions;
}

function isAutocompleteOpen() {
  return Boolean(autocompleteList && !autocompleteList.hidden && currentSuggestions.length > 0);
}

function closeAutocomplete() {
  activeSuggestionIndex = -1;
  if (searchInput) {
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.removeAttribute('aria-activedescendant');
  }
  if (autocompleteList) {
    autocompleteList.hidden = true;
    autocompleteList.innerHTML = '';
  }
}

function updateActiveOption() {
  if (!autocompleteList || !searchInput) return;
  const options = autocompleteList.querySelectorAll('[role="option"]');

  options.forEach((opt, idx) => {
    const isSelected = idx === activeSuggestionIndex;
    opt.setAttribute('aria-selected', String(isSelected));
    opt.classList.toggle('is-active', isSelected);
  });

  if (activeSuggestionIndex >= 0 && options[activeSuggestionIndex]) {
    const activeEl = options[activeSuggestionIndex];
    searchInput.setAttribute('aria-activedescendant', activeEl.id);
    if (typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  } else {
    searchInput.removeAttribute('aria-activedescendant');
  }
}

function selectSuggestion(suggestion) {
  if (!suggestion || !searchInput) return;
  cancelPendingAutocomplete();
  searchInput.value = suggestion.title;
  updateClearBtnVisibility();
  closeAutocomplete();
  executeSearch(suggestion.title, suggestion.id);
}

function renderSuggestions(suggestions) {
  if (!autocompleteList || !searchInput) return;
  currentSuggestions = Array.isArray(suggestions) ? suggestions : [];
  activeSuggestionIndex = -1;
  autocompleteList.innerHTML = '';

  if (currentSuggestions.length === 0) {
    closeAutocomplete();
    return;
  }

  currentSuggestions.forEach((item, index) => {
    const li = document.createElement('li');
    li.id = `autocomplete-option-${index}`;
    li.className = 'autocomplete-item';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');

    const titleWithYear = formatSuggestionTitle(item);
    const typeLabel = getMediaTypeLabel(item.media_type);
    const ratingHtml = item.vote_average
      ? `<span class="autocomplete-rating" aria-label="Rating ${escapeHtml(item.vote_average)} out of 10"><span aria-hidden="true">★</span> ${escapeHtml(item.vote_average)}</span>`
      : '';
    const subDetail = item.hint || (item.original_title ? `Original: ${item.original_title}` : '');
    const subHtml = subDetail
      ? `<span class="autocomplete-sub">${escapeHtml(subDetail)}</span>`
      : '';

    li.innerHTML = `
      <span class="autocomplete-main">
        <span class="autocomplete-title">${escapeHtml(titleWithYear)}</span>
        ${subHtml}
      </span>
      <span class="autocomplete-meta">
        <span class="autocomplete-type">${escapeHtml(typeLabel)}</span>
        ${ratingHtml}
      </span>
    `;

    // Prevent input blur before selection completes on mouse/touch
    li.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    li.addEventListener('click', () => {
      selectSuggestion(item);
    });

    autocompleteList.appendChild(li);
  });

  autocompleteList.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');
  searchInput.removeAttribute('aria-activedescendant');
  announceStatus(`${currentSuggestions.length} title ${currentSuggestions.length === 1 ? 'suggestion' : 'suggestions'} available. Use up and down arrows to navigate.`);
}

const debouncedRequestSuggestions = debounce(async (query) => {
  if (!searchInput) return;
  const trimmed = query.trim();
  if (trimmed.length < MIN_AUTOCOMPLETE_LENGTH) {
    currentSuggestions = [];
    closeAutocomplete();
    return;
  }

  if (autocompleteController) {
    autocompleteController.abort();
  }
  autocompleteController = new AbortController();
  const { signal } = autocompleteController;
  const mediaFilter = getSelectedMediaType();

  try {
    const suggestions = await fetchSuggestions(trimmed, mediaFilter, { signal });
    // Ignore stale results if the user already changed or submitted the input
    if (searchInput.value.trim() !== trimmed) return;
    renderSuggestions(suggestions);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    console.warn('Autocomplete failed:', err);
    closeAutocomplete();
  }
}, AUTOCOMPLETE_DEBOUNCE_MS);

function cancelPendingAutocomplete() {
  debouncedRequestSuggestions.cancel();
  if (autocompleteController) {
    autocompleteController.abort();
    autocompleteController = null;
  }
}

// ---------------------------------------------------------------------------
// Search Form & Input Handling
// ---------------------------------------------------------------------------
function getSelectedMediaType() {
  const selected = document.querySelector('input[name="mediaType"]:checked');
  return selected ? selected.value : 'all';
}

function updateClearBtnVisibility() {
  if (!clearSearchBtn || !searchInput) return;
  clearSearchBtn.hidden = searchInput.value.trim().length === 0;
}

function initSearchControls() {
  if (!searchInput) return;

  searchInput.addEventListener('input', () => {
    updateClearBtnVisibility();
    const query = searchInput.value.trim();
    if (query.length < MIN_AUTOCOMPLETE_LENGTH) {
      cancelPendingAutocomplete();
      currentSuggestions = [];
      closeAutocomplete();
      return;
    }
    debouncedRequestSuggestions(query);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;

    const open = isAutocompleteOpen();

    if (e.key === 'ArrowDown') {
      if (!open) {
        const query = searchInput.value.trim();
        if (query.length >= MIN_AUTOCOMPLETE_LENGTH) {
          if (currentSuggestions.length > 0) {
            e.preventDefault();
            renderSuggestions(currentSuggestions);
            activeSuggestionIndex = 0;
            updateActiveOption();
          } else {
            debouncedRequestSuggestions(query);
          }
        }
        return;
      }
      e.preventDefault();
      activeSuggestionIndex = (activeSuggestionIndex + 1) % currentSuggestions.length;
      updateActiveOption();
    } else if (e.key === 'ArrowUp') {
      if (!open) return;
      e.preventDefault();
      activeSuggestionIndex = activeSuggestionIndex <= 0
        ? currentSuggestions.length - 1
        : activeSuggestionIndex - 1;
      updateActiveOption();
    } else if (e.key === 'Enter') {
      if (open && activeSuggestionIndex >= 0 && currentSuggestions[activeSuggestionIndex]) {
        e.preventDefault();
        selectSuggestion(currentSuggestions[activeSuggestionIndex]);
      } else {
        cancelPendingAutocomplete();
        closeAutocomplete();
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        closeAutocomplete();
      }
    }
  });

  searchInput.addEventListener('blur', () => {
    // Allow click events on options to fire first if mousedown didn't prevent default
    window.setTimeout(() => {
      if (document.activeElement !== searchInput) {
        closeAutocomplete();
      }
    }, 120);
  });

  document.addEventListener('click', (e) => {
    if (searchForm && !searchForm.contains(e.target)) {
      closeAutocomplete();
    }
  });

  clearSearchBtn.addEventListener('click', () => {
    cancelPendingAutocomplete();
    currentSuggestions = [];
    closeAutocomplete();
    searchInput.value = '';
    updateClearBtnVisibility();
    searchInput.focus();
    hideResults();
    hideStateMessage();
    announceStatus('Search cleared');
  });

  // Keyboard shortcut: '/' focuses search input, 'Esc' clears search when dropdown is closed
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== searchInput && document.activeElement.tagName !== 'INPUT') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (e.key === 'Escape') {
      if (isAutocompleteOpen()) {
        closeAutocomplete();
      } else if (searchInput.value) {
        cancelPendingAutocomplete();
        searchInput.value = '';
        updateClearBtnVisibility();
        hideResults();
        hideStateMessage();
        announceStatus('Search cleared');
      }
    }
  });

  mediaTypeRadios.forEach(radio => {
    radio.addEventListener('change', () => {
      cancelPendingAutocomplete();
      currentSuggestions = [];
      closeAutocomplete();
      if (searchInput.value.trim()) {
        executeSearch(searchInput.value.trim());
      }
    });
  });

  quickTags.forEach(btn => {
    btn.addEventListener('click', () => {
      const query = btn.dataset.query;
      cancelPendingAutocomplete();
      currentSuggestions = [];
      closeAutocomplete();
      searchInput.value = query;
      updateClearBtnVisibility();
      executeSearch(query);
    });
  });

  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    cancelPendingAutocomplete();
    closeAutocomplete();
    const query = searchInput.value.trim();
    if (!query) {
      searchInput.focus();
      announceStatus('Please enter a movie or TV show title to search.');
      return;
    }
    executeSearch(query);
  });
}

// ---------------------------------------------------------------------------
// Search Execution & Data Fetching (Option 1 Backend Proxy)
// ---------------------------------------------------------------------------
function setLoadingState(loading) {
  isSearching = loading;
  if (searchSubmitBtn) {
    searchSubmitBtn.disabled = loading;
    searchSubmitBtn.setAttribute('aria-busy', String(loading));
  }
  if (searchSpinner) searchSpinner.hidden = !loading;
  if (searchBtnText) searchBtnText.textContent = loading ? 'Searching...' : 'Find Streaming Service';
}

function hideResults() {
  if (resultsSection) resultsSection.hidden = true;
  if (resultsContainer) resultsContainer.innerHTML = '';
  if (resultsCount) resultsCount.textContent = '';
}

function hideStateMessage() {
  if (stateMessage) {
    stateMessage.hidden = true;
    stateMessage.innerHTML = '';
  }
}

function showStateMessage({ icon, title, text, actionBtn }) {
  hideResults();
  if (!stateMessage) return;
  stateMessage.hidden = false;
  stateMessage.innerHTML = `
    <div class="state-icon" aria-hidden="true">${icon}</div>
    <h3 class="state-title">${title}</h3>
    <p class="state-text">${text}</p>
    ${actionBtn ? `<button type="button" class="btn btn-secondary" id="state-action-btn">${actionBtn.text}</button>` : ''}
  `;
  if (actionBtn) {
    document.getElementById('state-action-btn')?.addEventListener('click', actionBtn.onClick);
  }
}

function prioritizePreferredItem(items, preferredId) {
  if (!preferredId || !Array.isArray(items) || items.length === 0) return items;
  const idx = items.findIndex(item => item.id === preferredId);
  if (idx <= 0) return items;
  const copy = [...items];
  const [match] = copy.splice(idx, 1);
  copy.unshift(match);
  return copy;
}

async function executeSearch(query, preferredId = null) {
  if (isSearching) return;
  setLoadingState(true);
  hideStateMessage();
  announceStatus(`Searching for "${query}" in Canada...`);

  const mediaFilter = getSelectedMediaType();

  try {
    let results = [];
    let isDemo = false;

    // Query secure backend proxy endpoint
    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(mediaFilter)}`);
      if (response.ok) {
        const payload = await response.json();
        results = payload.results || [];
        isDemo = Boolean(payload.isDemo);
        updateBackendStatusUI(isDemo);
      } else {
        throw new Error(`API returned HTTP ${response.status}`);
      }
    } catch (networkErr) {
      // Offline / file:// protocol fallback
      console.warn('Backend proxy unreachable, falling back to local demo dataset:', networkErr);
      results = searchDemoData(query, mediaFilter);
      isDemo = true;
      updateBackendStatusUI(true);
    }

    setLoadingState(false);

    if (!results || results.length === 0) {
      showZeroResultsState(query, isDemo);
    } else {
      renderResults(prioritizePreferredItem(results, preferredId), query);
    }
  } catch (err) {
    console.error('Search error:', err);
    setLoadingState(false);
    showErrorState(err.message || 'An error occurred while fetching streaming data.');
  }
}

// ---------------------------------------------------------------------------
// Render Results (WCAG 2.1 AA Compliant Cards)
// ---------------------------------------------------------------------------
function getStreamingServiceDirectUrl(providerName, title, justwatchUrl) {
  if (CANADIAN_PROVIDER_DIRECT_LINKS[providerName]) {
    return CANADIAN_PROVIDER_DIRECT_LINKS[providerName](title);
  }
  return justwatchUrl || `https://www.justwatch.com/ca/search?q=${encodeURIComponent(title)}`;
}

function renderResults(items, query) {
  if (!resultsContainer || !resultsSection) return;
  resultsContainer.innerHTML = '';
  resultsSection.hidden = false;

  const countText = `${items.length} ${items.length === 1 ? 'title' : 'titles'} found in Canada`;
  if (resultsCount) resultsCount.textContent = countText;
  announceStatus(`Search complete. ${countText} for "${query}".`);

  items.forEach(item => {
    const card = createShowCard(item);
    resultsContainer.appendChild(card);
  });

  resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function createShowCard(item) {
  const card = document.createElement('article');
  card.className = 'show-card';
  card.setAttribute('role', 'listitem');
  card.setAttribute('aria-labelledby', `title-${item.id}`);

  const typeLabel = getMediaTypeLabel(item.media_type);
  const yearDisplay = item.year ? `(${item.year})` : '';

  let posterHtml = '';
  if (item.poster_path) {
    posterHtml = `
      <div class="poster-container">
        <img 
          src="${item.poster_path}" 
          alt="Promotional poster for ${escapeHtml(item.title)}" 
          class="poster-image" 
          loading="lazy"
          onerror="this.parentElement.innerHTML='<div class=\\'poster-fallback\\'><span aria-hidden=\\'true\\'>🎬</span><span>No Poster Available</span></div>'"
        >
      </div>
    `;
  } else {
    posterHtml = `
      <div class="poster-container">
        <div class="poster-fallback">
          <span aria-hidden="true" style="font-size: 2rem;">🎬</span>
          <span>No Poster Available</span>
        </div>
      </div>
    `;
  }

  let streamingHtml = '';
  const ca = item.ca_providers;

  if (ca && ca.flatrate && ca.flatrate.length > 0) {
    const providerListItems = ca.flatrate.map(p => {
      const directUrl = getStreamingServiceDirectUrl(p.provider_name, item.title, ca.justwatch_url);
      const logoHtml = p.logo_path
        ? `<img src="${p.logo_path}" alt="" aria-hidden="true" class="provider-logo">`
        : `<span aria-hidden="true">📺</span>`;

      return `
        <li class="provider-item">
          <a 
            href="${directUrl}" 
            target="_blank" 
            rel="noopener noreferrer" 
            class="provider-link" 
            aria-label="Stream ${escapeHtml(item.title)} on ${escapeHtml(p.provider_name)} in Canada (opens in a new tab)"
          >
            ${logoHtml}
            <span>${escapeHtml(p.provider_name)}</span>
            <span class="external-arrow" aria-hidden="true">↗</span>
          </a>
        </li>
      `;
    }).join('');

    streamingHtml = `
      <div class="streaming-section">
        <div class="streaming-heading">
          <span>Streaming in Canada On:</span>
          <span class="badge badge-active">Available</span>
        </div>
        <ul class="provider-list" aria-label="Canadian subscription streaming platforms">
          ${providerListItems}
        </ul>
        ${ca.justwatch_url ? `
          <a 
            href="${ca.justwatch_url}" 
            target="_blank" 
            rel="noopener noreferrer" 
            class="watch-hub-cta"
            aria-label="View all Canadian streaming, rental, and purchase options for ${escapeHtml(item.title)} on JustWatch (opens in a new tab)"
          >
            <span>View full Canada streaming guide on JustWatch</span>
            <span aria-hidden="true">↗</span>
          </a>
        ` : ''}
      </div>
    `;
  } else {
    let extraOptions = '';
    if (ca && (ca.rent?.length || ca.buy?.length)) {
      const optionsList = [...(ca.rent || []), ...(ca.buy || [])]
        .map(p => p.provider_name)
        .filter((v, i, a) => a.indexOf(v) === i)
        .slice(0, 4)
        .join(', ');

      extraOptions = `
        <div class="buy-rent-options">
          Available to rent or buy digitally on: <strong>${escapeHtml(optionsList)}</strong>
        </div>
      `;
    }

    streamingHtml = `
      <div class="streaming-section">
        <div class="not-streaming-notice">
          <strong>Not currently on subscription streaming in Canada.</strong>
          ${extraOptions}
        </div>
        ${ca?.justwatch_url ? `
          <a 
            href="${ca.justwatch_url}" 
            target="_blank" 
            rel="noopener noreferrer" 
            class="watch-hub-cta"
            aria-label="Check rental and digital purchase availability for ${escapeHtml(item.title)} in Canada on JustWatch (opens in a new tab)"
          >
            <span>Check for digital rental or purchase options</span>
            <span aria-hidden="true">↗</span>
          </a>
        ` : ''}
      </div>
    `;
  }

  card.innerHTML = `
    ${posterHtml}
    <div class="card-content">
      <div class="card-header-row">
        <span class="media-type-badge">${typeLabel}</span>
        ${item.vote_average ? `
          <div class="card-score" aria-label="Rating: ${item.vote_average} out of 10">
            <span class="star-icon" aria-hidden="true">★</span>
            <span>${item.vote_average}</span>
          </div>
        ` : ''}
      </div>

      <h3 id="title-${item.id}" class="card-title">${escapeHtml(item.title)}</h3>
      <p class="card-meta">${typeLabel} ${yearDisplay}</p>
      <p class="card-overview">${escapeHtml(item.overview)}</p>

      ${streamingHtml}
    </div>
  `;

  return card;
}

// ---------------------------------------------------------------------------
// Empty & Error States
// ---------------------------------------------------------------------------
function showZeroResultsState(query, isDemo) {
  let hint = 'Try checking for typos or searching with a different title keyword.';
  if (isDemo) {
    hint = `In Demo Mode, try searching titles like <strong>"The Last of Us", "Dune", "Succession", "Schitt's Creek", "Fallout", "Stranger Things"</strong>, or add your free TMDB API key to the server environment to search any title.`;
  }

  showStateMessage({
    icon: '🔍',
    title: `No streaming results found for "${escapeHtml(query)}"`,
    text: hint
  });

  announceStatus(`No streaming results found for "${query}" in Canada.`);
}

function showErrorState(errorMessage) {
  showStateMessage({
    icon: '⚠️',
    title: 'Unable to Complete Search',
    text: escapeHtml(errorMessage)
  });

  announceStatus(`Search error: ${errorMessage}`);
}

// ---------------------------------------------------------------------------
// Helper: HTML Escaping
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ---------------------------------------------------------------------------
// Initialization & Environment Support
// ---------------------------------------------------------------------------
function init() {
  if (!isBrowser) return;
  initTheme();
  initSearchControls();
}

if (isBrowser) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}

export {
  TMDB_IMAGE_BASE,
  TMDB_LOGO_BASE,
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
};
