import { collectionIndex, initializeGlobalSearch } from './studio-search.js';
import { legacyWingRoutes } from '../data/wing-legacy-routes';
import { withBase } from '../lib/urls';
import { COLLECTION_PAGE_SIZE, COLLECTION_FILTER_KEYS, DEFAULT_COLLECTION_SORT, workCardSortValues, normalizeCollectionText, readCollectionState, writeCollectionState, selectCollectionWindow, collectionPageNumber } from '../lib/collection-window.mjs';
import { createCollectionCard } from '../lib/collection-card.mjs';
import { groupMakerFacet } from '../lib/maker-groups.mjs';
import { isWithinInteractivePreviewBudget } from '../lib/viewer-preview.mjs';
import { hasWorldCollectionFilter, readWorldCollectionFilter, clearWorldCollectionFilter } from '../lib/world-selection.mjs';

// Framed miniatures reuse one native viewer and never create collection tools or nested frames.
const isStudioPeek = window.parent !== window && new URLSearchParams(location.search).get('studio-peek') === '1';
if (!isStudioPeek && !document.documentElement.classList.contains('studio-peek')) {
// Collection enhancements preserve the native work viewer and its model settings.
const STORAGE_KEY = 'atrium-studio-saved-v1';
const PAGE_SIZE = COLLECTION_PAGE_SIZE;
const FILTER_KEYS = COLLECTION_FILTER_KEYS;
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const saveButtons = new Map();
const explorers = [];
let activePeek = null;
let peekOpenTimer = 0;
let peekCloseTimer = 0;
let peekPendingCard = null;
let storageAvailable = true;
let saved = readSaved();
let enhancePeekCards = () => {};

function normalize(value) {
  return normalizeCollectionText(value);
}

function workPath(value) {
  try {
    const url = new URL(value, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/works/') || url.pathname === '/works/') return '';
    return `${url.pathname.replace(/\/+$/, '')}/`;
  } catch { return ''; }
}

function readSaved() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return new Set(Array.isArray(value) ? value.filter(item => typeof item === 'string').map(workPath).filter(Boolean) : []);
  } catch {
    storageAvailable = false;
    return new Set();
  }
}

function announce(message) {
  let region = document.querySelector('[data-studio-announcement]');
  if (!region) {
    region = document.createElement('p');
    region.className = 'studio-announcement v3-sr-only';
    region.dataset.studioAnnouncement = '';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.append(region);
  }
  region.textContent = message;
}

function icon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4Z');
  svg.append(path);
  return svg;
}

function updateSavedUI() {
  for (const [pathname, buttons] of saveButtons) {
    const isSaved = saved.has(pathname);
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(isSaved));
      button.setAttribute('aria-label', `${isSaved ? 'Remove' : 'Save'} ${button.dataset.studioWorkTitle}${isSaved ? ' from saved works' : ''}`);
      button.title = isSaved ? 'Remove from saved works' : 'Save this work on this browser';
      button.querySelector('.studio-save-label').textContent = isSaved ? 'Saved' : 'Save';
    }
  }
  for (const count of document.querySelectorAll('[data-studio-saved-count]')) {
    count.textContent = String(saved.size);
    count.hidden = saved.size === 0;
  }
}

function addSaveButton(container, pathname, title, objectPage = false) {
  if (!pathname) return;
  const existing = container.querySelector(':scope > [data-studio-save]');
  if (existing) {
    if (!saveButtons.has(pathname)) saveButtons.set(pathname, new Set());
    saveButtons.get(pathname).add(existing);
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `studio-save${objectPage ? ' studio-save--object' : ''}`;
  button.dataset.studioSave = pathname;
  button.dataset.studioWorkTitle = title || 'this work';
  const label = document.createElement('span');
  label.className = 'studio-save-label';
  button.append(icon(), label);
  container.append(button);
  if (!saveButtons.has(pathname)) saveButtons.set(pathname, new Set());
  saveButtons.get(pathname).add(button);
}

for (const card of document.querySelectorAll('[data-v3-card]')) {
  const link = card.querySelector('a[href]');
  if (link) addSaveButton(card, workPath(link.href), card.querySelector('h3')?.textContent?.trim());
}
const objectActions = document.querySelector('[data-work-save-slot]');
if (objectActions) addSaveButton(objectActions, workPath(location.href), document.querySelector('h1')?.textContent?.trim(), true);

document.addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest('[data-studio-save]') : null;
  if (!button) return;
  const pathname = button.dataset.studioSave;
  if (!pathname) return;
  const wasSaved = saved.has(pathname);
  if (wasSaved) saved.delete(pathname); else saved.add(pathname);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...saved]));
    storageAvailable = true;
  } catch { storageAvailable = false; }
  updateSavedUI();
  for (const explorer of explorers) explorer.refreshSaved();
  announce(`${wasSaved ? 'Removed from saved works.' : 'Work saved.'}${storageAvailable ? ' Saved works are stored on this browser.' : ' Browser storage is unavailable; this change lasts for this visit.'}`);
  if (button.closest('[data-v3-card]')?.hidden) document.querySelector('[data-studio-saved-toggle]')?.focus();
});

window.addEventListener('storage', event => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  saved = readSaved();
  updateSavedUI();
  for (const explorer of explorers) explorer.refreshSaved();
});

async function initializeExplorer(explorer) {
  const form = explorer.querySelector('[data-v3-filter-form]');
  const search = explorer.querySelector('[data-v3-search]');
  const grid = explorer.querySelector('[data-v3-grid]');
  const count = explorer.querySelector('[data-v3-count]');
  const empty = explorer.querySelector('[data-v3-empty]');
  if (!form || !search || !grid || !count || !empty) return;
  if (hasWorldCollectionFilter(location.search)) {
    grid.hidden = true;
    count.textContent = 'Finding works from this origin…';
  }
  const filters = [...form.querySelectorAll('[data-v3-filter]')];
  const initialCards = [...grid.querySelectorAll('[data-v3-card]')];
  let records = initialCards.map(card => {
    const sortValues = workCardSortValues(card);
    return { card, ...sortValues, maker: card.dataset.maker || '',
      search: normalize(`${card.dataset.search || ''} ${sortValues.title} ${sortValues.makerLabel}`), pathname: workPath(sortValues.slug),
      facets: Object.fromEntries(FILTER_KEYS.map(key => [key, card.dataset[key] || ''])) };
  });
  const status = explorer.querySelector('[data-studio-index-status]');
  const pagination = explorer.querySelector('[data-studio-pagination]');
  const indexURL = explorer.dataset.studioIndexUrl;
  const cardData = new Map();
  const chunkRequests = new Map();
  const originBadge = explorer.querySelector('[data-studio-origin-filter]');
  const originLabel = explorer.querySelector('[data-studio-origin-label]');
  let worldDataRequest;
  let originFilter = null;
  function showOriginFailure() {
    grid.hidden = true; empty.hidden = true;
    count.textContent = 'The selected origin could not be loaded.';
    if (originBadge) originBadge.hidden = true;
    if (status) {
      status.hidden = false;
      const text = document.createTextNode('Works from this place are unavailable right now. ');
      const clear = document.createElement('button');
      clear.type = 'button'; clear.className = 'studio-view-button';
      clear.textContent = 'Clear place filter';
      clear.addEventListener('click', () => {
        const destination = new URL(explorer.dataset.studioEntrance || location.pathname, location.href);
        destination.search = clearWorldCollectionFilter(location.search).toString();
        location.assign(destination.href);
      }, { once: true });
      status.replaceChildren(text, clear);
    }
    if (pagination) pagination.hidden = true;
  }
  async function readOriginFilter() {
    if (!hasWorldCollectionFilter(location.search)) return null;
    if (!worldDataRequest) {
      worldDataRequest = (async () => {
        const source = new URL(explorer.dataset.worldDataUrl || '', location.href);
        if (!explorer.dataset.worldDataUrl || source.origin !== location.origin) throw new Error('Origin metadata must be local');
        const response = await fetch(source, { credentials: 'same-origin', cache: 'no-cache' });
        if (!response.ok) throw new Error('Origin metadata is unavailable');
        return response.json();
      })();
    }
    return readWorldCollectionFilter(location.search, await worldDataRequest);
  }
  let mountedCards = new Map(records.map(record => [record.pathname, record.card]));
  const originalCards = indexURL ? new Map() : new Map(mountedCards);
  if (indexURL) {
    if (status) { status.hidden = false; status.textContent = 'Preparing search across the collection…'; }
    try {
      records = (await collectionIndex()).filter(record => explorer.dataset.studioSpatial !== 'true' || Boolean(record.size));
      for (const record of records) record.pathname = workPath(withBase(`/works/${record.slug}/`));
    } catch {
      if (hasWorldCollectionFilter(location.search)) { showOriginFailure(); return; }
      if (explorer.hasAttribute('data-saved-pending')) {
        explorer.removeAttribute('data-saved-pending');
        count.textContent = 'Saved works could not load. Showing all works instead.';
      }
      if (status) {
        status.hidden = false;
        status.textContent = 'Search could not load. You can still open the works below and continue using the page links. ';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Retry search';
        retry.addEventListener('click', () => initializeExplorer(explorer), { once: true });
        status.append(retry);
      }
      return;
    }
  }
  for (const control of form.querySelectorAll('input, select, button')) control.disabled = false;
  async function ensureCards(selected) {
    const chunks = new Set(selected.filter(record => !mountedCards.has(record.pathname) && !originalCards.has(record.pathname) && !cardData.has(record.pathname)).map(record => record.chunk));
    await Promise.all([...chunks].map(chunk => {
      if (!chunkRequests.has(chunk)) {
        const request = fetch(`${explorer.dataset.studioChunkRoot}${chunk}.json?v=${encodeURIComponent(explorer.dataset.studioRevision)}`, { credentials: 'same-origin', cache: 'no-cache' }).then(async response => {
          if (!response.ok) throw new Error('Card details unavailable');
          const payload = await response.json();
          if (payload?.version !== 1 || payload.revision !== explorer.dataset.studioRevision || payload.chunk !== chunk || !Array.isArray(payload.cards)) throw new Error('Invalid card details');
          for (const card of payload.cards) {
            const pathname = workPath(card.href);
            if (!pathname) throw new Error('Invalid work identity');
            cardData.set(pathname, card);
          }
        }).catch(error => { chunkRequests.delete(chunk); throw error; });
        chunkRequests.set(chunk, request);
      }
      return chunkRequests.get(chunk);
    }));
  }
  const makers = new Map();
  for (const record of records) if (record.maker) {
    const group = groupMakerFacet(record.maker,record.makerLabel || record.maker.replace(/-/g,' '));
    if (!makers.has(group.value)) makers.set(group.value,group.label);
  }
  const maker = form.querySelector('[data-studio-maker]');
  for (const [value, label] of [...makers].sort((a, b) => collator.compare(a[1], b[1]))) {
    maker.add(new Option(label, value));
  }
  const sort = form.querySelector('[data-studio-sort]');
  const densityButtons = form.querySelectorAll('[data-studio-density-button]');
  const savedToggle = form.querySelector('[data-studio-saved-toggle]');
  const filterToggle = form.querySelector('.collection-filters');
  const filterPanel = form.querySelector('.collection-facets');
  const tags = form.querySelector('[data-active-filters]');
  const clearFilters = form.querySelector('[data-v3-reset]');
  const emptyReset = empty.querySelector('[data-v3-empty-reset]');
  const heading = document.querySelector('[data-collection-title]');
  const defaultTitle = heading?.textContent;
  const spatial = explorer.dataset.studioSpatial === 'true';

  function showFilters(open) {
    filterPanel.hidden = !open;
    filterToggle.setAttribute('aria-expanded', String(open));
  }
  filterToggle.addEventListener('click', () => showFilters(filterPanel.hidden));
  form.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !filterPanel.hidden && event.target !== search) {
      showFilters(false);
      filterToggle.focus();
    }
  });
  function showActiveFilters() {
    const active = [maker, ...filters].filter(select => select.value);
    tags.hidden = !active.length;
    clearFilters.hidden = !active.length && !search.value.trim() && !originFilter;
    tags.replaceChildren();
    for (const select of active) {
      const button = document.createElement('button');
      button.type = 'button';
      const label = select.selectedOptions[0].textContent;
      button.textContent = label;
      button.setAttribute('aria-label', `Remove filter: ${label}`);
      button.addEventListener('click', () => {
        select.value = '';
        filterToggle.focus();
        update();
      });
      tags.append(button);
    }
  }
  const more = document.createElement('button');
  more.hidden = true;
  more.type = 'button';
  more.className = 'studio-load-more';
  more.dataset.studioLoadMore = '';
  grid.after(more);
  let density = 'grid';
  let savedOnly = false;
  let limit = PAGE_SIZE;
  let offset = (collectionPageNumber(location.pathname) - 1) * PAGE_SIZE;
  let timer = 0;
  let renderRequest = 0;
  let lastRenderFailed = false;
  let legacyWingNotice = null;

  function explainLegacyWings(params) {
    legacyWingNotice?.remove();
    legacyWingNotice = null;
    const retiredIds = [...new Set(params.getAll('wing'))].filter(id => Object.hasOwn(legacyWingRoutes, id));
    if (!retiredIds.length) return false;
    // A historical entrance can span several continents. Clear the ambiguous
    // filter rather than silently selecting one of its modern destinations.
    params.delete('wing');
    const suffix = params.toString();
    history.replaceState(history.state, '', `${location.pathname}${suffix ? `?${suffix}` : ''}${location.hash}`);
    const notice = document.createElement('aside');
    notice.dataset.studioLegacyWing = '';
    notice.setAttribute('aria-label', 'Updated wing navigation');
    Object.assign(notice.style, { marginBlock: '0 20px', padding: '16px', border: '1px solid var(--v3-line, #c9c9c9)', lineHeight: '1.6', fontSize: '14px' });
    const heading = document.createElement('strong');
    heading.textContent = 'The wings have changed';
    notice.append(heading);
    for (const id of retiredIds) {
      const explanation = document.createElement('p');
      explanation.style.marginBlock = '8px';
      explanation.textContent = legacyWingRoutes[id].line.replace('Choose a regional wing below', 'Choose a regional wing');
      notice.append(explanation);
    }
    const cleared = document.createElement('p');
    cleared.style.marginBlock = '8px';
    cleared.textContent = `${retiredIds.length === 1 ? 'The retired wing filter has' : 'The retired wing filters have'} been cleared. Your other filters remain in place.`;
    notice.append(cleared);
    const links = document.createElement('nav');
    links.setAttribute('aria-label', 'Related wing entrances');
    Object.assign(links.style, { display: 'flex', flexWrap: 'wrap', gap: '8px 20px' });
    const wingSelect = filters.find(select => select.dataset.v3Filter === 'wing');
    for (const id of new Set(retiredIds.flatMap(id => legacyWingRoutes[id].destinations))) {
      const link = document.createElement('a');
      link.href = withBase(`/wings/${id}/`);
      link.textContent = [...(wingSelect?.options || [])].find(option => option.value === id)?.textContent || id;
      links.append(link);
    }
    for (const id of retiredIds) {
      const link = document.createElement('a');
      link.href = withBase(`/wings/${id}/`);
      link.textContent = `About the former ${legacyWingRoutes[id].name} wing`;
      links.append(link);
    }
    notice.append(links);
    form.before(notice);
    legacyWingNotice = notice;
    return true;
  }

  function readURL() {
    const params = new URLSearchParams(location.search);
    const retiredWing = explainLegacyWings(params);
    const state = readCollectionState(params);
    search.value = state.q;
    maker.value = groupMakerFacet(state.maker,'').value;
    for (const select of filters) select.value = state[select.dataset.v3Filter] || '';
    sort.value = !indexURL && state.sort === DEFAULT_COLLECTION_SORT ? 'date-latest' : state.sort;
    savedOnly = state.saved;
    density = state.density;
    limit = PAGE_SIZE;
    const refined = state.q || state.maker || state.saved || state.sort !== DEFAULT_COLLECTION_SORT
      || hasWorldCollectionFilter(params) || FILTER_KEYS.some(key => state[key]);
    offset = refined ? 0 : (collectionPageNumber(location.pathname) - 1) * PAGE_SIZE;
    return retiredWing;
  }

  function currentState() {
    return { q: search.value, maker: maker.value, ...Object.fromEntries(filters.map(select => [select.dataset.v3Filter, select.value])), sort: sort.value, saved: savedOnly, density };
  }

  function writeURL() {
    const params = writeCollectionState(location.search, currentState());
    const suffix = params.toString();
    const pathname = offset ? location.pathname : explorer.dataset.studioEntrance || location.pathname;
    history.replaceState(history.state, '', `${pathname}${suffix ? `?${suffix}` : ''}${location.hash}`);
    syncCollectionLinks(suffix);
  }

  function syncCollectionLinks(suffix) {
    for (const link of explorer.querySelectorAll('[data-v3-collection-view]')) {
      const url = new URL(link.href, location.href);
      url.search = suffix;
      link.href = url.href;
    }
  }

  async function render(updateURL = true) {
    const request = ++renderRequest;
    try {
      originFilter = await readOriginFilter();
      if (request !== renderRequest) return;
    } catch {
      if (request !== renderRequest) return;
      showOriginFailure(); more.hidden = true;
      return;
    }
    if (originBadge) originBadge.hidden = !originFilter;
    if (originLabel && originFilter) originLabel.textContent = `${originFilter.label} · ${originFilter.periodLabel}`;
    showActiveFilters();
    if (heading) heading.textContent = savedOnly ? (spatial ? 'Saved in AR / VR' : 'Saved works') : defaultTitle;
    savedToggle.setAttribute('aria-pressed', String(savedOnly));
    const sourceRecords = originFilter ? records.filter(record => originFilter.slugs.has(record.slug)) : records;
    explorer.dataset.studioOrigin = originFilter?.place || '';
    explorer.dataset.studioOriginCount = String(sourceRecords.length);
    const result = selectCollectionWindow(sourceRecords, currentState(), { saved, offset, limit });
    if (updateURL) writeURL();
    else syncCollectionLinks(new URLSearchParams(location.search).toString());
    const missing = result.records.some(record => !mountedCards.has(record.pathname));
    if (missing) {
      grid.setAttribute('aria-busy', 'true');
      more.disabled = true;
      if (status) { status.hidden = false; status.textContent = 'Loading matching works…'; }
    }
    try {
      await ensureCards(result.records);
      if (request !== renderRequest) return;
      // Create all new cards before replacing anything, retaining the readable
      // current page if a partial network response is missing or malformed.
      const nextCards = new Map(result.records.map(record => [record.pathname, mountedCards.get(record.pathname) || originalCards.get(record.pathname) || createCollectionCard(document, cardData.get(record.pathname), { spatial: explorer.dataset.studioSpatial === 'true' })]));
      const focusedCard = document.activeElement instanceof Element ? document.activeElement.closest('[data-v3-card]') : null;
      const focusedPath = focusedCard && grid.contains(focusedCard) ? workPath(focusedCard.querySelector('a[href]')?.href || '') : '';
      if (activePeek && !nextCards.has(workPath(activePeek.card.querySelector('a[href]')?.href || ''))) closePeek();
      for (const [pathname, card] of mountedCards) if (!nextCards.has(pathname)) card.remove();
      if (focusedPath && !nextCards.has(focusedPath)) savedToggle.focus();
      let index = 0;
      for (const [pathname, card] of nextCards) {
        if (grid.children[index] !== card) {
          if (activePeek?.card === card) closePeek();
          grid.insertBefore(card, grid.children[index] || null);
        }
        addSaveButton(card, pathname, card.querySelector('h3')?.textContent?.trim());
        index += 1;
      }
      mountedCards = nextCards;
      // Detached cards are discarded; metadata and JSON, rather than thousands
      // of DOM nodes or save-button references, are the long-lived cache.
      for (const [pathname, buttons] of saveButtons) {
        for (const button of buttons) if (!button.isConnected) buttons.delete(button);
        if (!buttons.size) saveButtons.delete(pathname);
      }
      enhancePeekCards(grid);
      updateSavedUI();
      if (pagination) pagination.hidden = true;
      if (status) status.hidden = true;
      lastRenderFailed = false;
    } catch {
      if (request !== renderRequest) return;
      for (const record of result.records) if (!mountedCards.has(record.pathname) && !originalCards.has(record.pathname)) {
        cardData.delete(record.pathname);
        chunkRequests.delete(record.chunk);
      }
      if (status) { status.hidden = false; status.textContent = 'These results could not load. Try again, or continue with the page links below.'; }
      if (pagination) pagination.hidden = false;
      more.hidden = false;
      more.disabled = false;
      more.textContent = 'Retry loading results';
      lastRenderFailed = true;
      grid.removeAttribute('aria-busy');
      return;
    }
    grid.removeAttribute('aria-busy');
    explorer.removeAttribute('data-studio-origin-pending');
    explorer.removeAttribute('data-saved-pending');
    more.disabled = false;
    const matches = result.total;
    const shown = result.records.length;
    const range = offset ? `${(offset + 1).toLocaleString('en-US')}–${(offset + shown).toLocaleString('en-US')}` : shown.toLocaleString('en-US');
    const query = search.value.trim();
    const queryLabel = query ? ` for “${query}”` : '';
    const originName = originFilter ? ` from ${originFilter.label}` : '';
    const noSaved = savedOnly && !saved.size;
    const onlySaved = savedOnly && clearFilters.hidden;
    const total = matches.toLocaleString('en-US');
    const summary = shown === matches ? total : `${range} of ${total}`;
    const message = matches
      ? `${summary} ${savedOnly ? 'saved ' : ''}${matches === 1 ? 'work' : 'works'}${originName}${queryLabel}`
      : noSaved && !query ? 'No works saved yet' : `No ${savedOnly ? 'saved ' : ''}works${originName}${queryLabel}`;
    if (count.textContent !== message) count.textContent = message;
    grid.hidden = matches === 0;
    empty.hidden = matches !== 0;
    more.hidden = !result.hasMore;
    const remaining = Math.min(PAGE_SIZE, Math.max(0, matches - offset - shown));
    more.textContent = `Show ${remaining} more ${remaining === 1 ? 'work' : 'works'}`;
    explorer.dataset.studioDensity = density;
    for (const button of densityButtons) button.setAttribute('aria-pressed', String(button.dataset.studioDensityButton === density));
    const emptyHeading = empty.querySelector('strong');
    const emptyText = empty.querySelector('p');
    if (!matches) {
      if (noSaved) {
        emptyHeading.textContent = 'Start your own collection';
        emptyText.textContent = storageAvailable
          ? 'Select the bookmark on any work to save it in this browser.'
          : 'Bookmark works to see them here. Browser storage is unavailable, so saves only last on this page.';
      } else if (onlySaved) {
        emptyHeading.textContent = 'No saved works in this view';
        emptyText.textContent = spatial ? 'None of your saved works are available in AR or VR.' : 'Bookmark a work in this collection to see it here.';
      } else {
        emptyHeading.textContent = savedOnly ? 'No matching saved works' : 'No matching works';
        emptyText.textContent = 'Try fewer words or remove a filter to see more works.';
      }
      emptyReset.textContent = noSaved || onlySaved ? (spatial ? 'Browse AR / VR' : 'Browse all works') : 'Clear filters';
    }
    explorer.dispatchEvent(new CustomEvent('atrium:collection-rendered', { bubbles: true }));
  }

  function update() {
    window.clearTimeout(timer);
    limit = PAGE_SIZE;
    offset = 0;
    // When editing a pinned toolbar, show the first match instead of leaving
    // the visitor partway down the new results. Leave Back and Show more alone.
    if (explorer.getBoundingClientRect().top < 0 && form.getBoundingClientRect().top >= 0) {
      explorer.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    render();
  }
  search.addEventListener('input', () => { renderRequest += 1; window.clearTimeout(timer); timer = window.setTimeout(update, 120); });
  search.addEventListener('search', update);
  for (const select of [...filters, maker, sort]) select.addEventListener('change', update);
  for (const button of densityButtons) button.addEventListener('click', () => { density = button.dataset.studioDensityButton; render(); });
  savedToggle.addEventListener('click', () => { savedOnly = !savedOnly; update(); });
  more.addEventListener('click', () => { if (!lastRenderFailed) limit += PAGE_SIZE; render(); });
  form.addEventListener('submit', event => { event.preventDefault(); update(); });
  form.addEventListener('reset', event => {
    event.preventDefault();
    search.value = '';
    for (const select of [...filters, maker]) select.value = '';
    // Keep display preferences and the saved collection when clearing a search.
    if (document.activeElement === clearFilters) filterToggle.focus();
    if (hasWorldCollectionFilter(location.search)) {
      const params = clearWorldCollectionFilter(location.search);
      history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
    }
    update();
  });
  explorer.querySelector('[data-studio-origin-clear]')?.addEventListener('click', () => {
    const params = clearWorldCollectionFilter(location.search);
    history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
    update();
  });
  emptyReset.addEventListener('click', () => {
    const browseAll = savedOnly && (!saved.size || clearFilters.hidden);
    if (browseAll) savedOnly = false;
    const focus = !browseAll && search.value.trim() ? search : filterToggle;
    form.reset();
    focus.focus();
  });
  window.addEventListener('popstate', () => { window.clearTimeout(timer); readURL(); render(false); });
  explorers.push({ refreshSaved() { if (savedOnly) render(false); } });
  const retiredWing = readURL();
  render(!retiredWing);
}

for (const explorer of document.querySelectorAll('[data-studio-explorer]')) initializeExplorer(explorer);
updateSavedUI();

initializeGlobalSearch();

function closePeek() {
  window.clearTimeout(peekCloseTimer);
  if (!activePeek) return;
  window.clearTimeout(activePeek.timeout);
  activePeek.frame.remove();
  activePeek.card.classList.remove('is-studio-peeking', 'is-studio-live');
  activePeek.button.setAttribute('aria-pressed', 'false');
  activePeek = null;
}

function initializePeeks() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const hoverPointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const automaticAllowed = () => hoverPointer.matches && !reducedMotion.matches && !navigator.connection?.saveData;
  function cancelScheduled() {
    window.clearTimeout(peekOpenTimer);
    peekPendingCard = null;
  }
  function fail(request) {
    if (activePeek !== request) return;
    const explicit = request.pinned;
    closePeek();
    if (explicit) announce('This miniature is unavailable. Open the work to explore its full 3D view.');
  }
  function mount(card, button, image, work, title, explicit = false) {
    cancelScheduled();
    window.clearTimeout(peekCloseTimer);
    if (card.hidden) return;
    if (activePeek?.card === card && (!explicit || activePeek.ready || activePeek.pinned)) {
      if (explicit) activePeek.pinned = true;
      return;
    }
    closePeek();
    const frame = document.createElement('iframe');
    frame.className = 'studio-peek-frame';
    frame.title = `${title} — 3D miniature`;
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.style.pointerEvents = 'none';
    const link = card.querySelector('a[href]');
    const url = new URL(link.href, location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('studio-peek', '1');
    frame.src = url.href;
    const request = { card, button, frame, work, pinned: explicit, ready: false, timeout: 0 };
    activePeek = request;
    card.classList.add('is-studio-peeking');
    button.setAttribute('aria-pressed', 'true');
    frame.addEventListener('error', () => fail(request), { once: true });
    image.append(frame);
    request.timeout = window.setTimeout(() => { if (!request.ready) fail(request); }, 20000);
  }
  function leave(card) {
    if (peekPendingCard === card) cancelScheduled();
    if (activePeek?.card !== card || activePeek.pinned) return;
    window.clearTimeout(peekCloseTimer);
    peekCloseTimer = window.setTimeout(() => {
      if (activePeek?.card === card && !activePeek.pinned && !card.matches(':hover') && !card.contains(document.activeElement)) closePeek();
    }, 200);
  }
  function enhance(root = document) {
  for (const card of root.querySelectorAll('[data-v3-card]')) {
    const image = card.querySelector('.v3-card__image');
    const link = card.querySelector('a[href]');
    const pathname = workPath(link?.href || '');
    if (!image || !pathname || card.dataset.studioPeekAvailable === 'false' || card.querySelector(':scope > .studio-peek-trigger')) continue;
    const previewBytes = Number(card.dataset.studioPreviewBytes);
    const withinAutomaticBudget = isWithinInteractivePreviewBudget(previewBytes) && previewBytes <= 8 * 1024 * 1024;
    let work;
    try { work = decodeURIComponent(pathname.slice('/works/'.length).replace(/\/$/, '')); } catch { continue; }
    const title = card.querySelector('h3')?.textContent?.trim() || 'this work';
    if (!isWithinInteractivePreviewBudget(previewBytes)) {
      const detail = document.createElement('a');
      detail.className = 'studio-peek-trigger';
      detail.href = link.href;
      detail.setAttribute('aria-label', `View ${title} in 3D`);
      detail.textContent = '3D';
      card.append(detail);
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'studio-peek-trigger';
    button.setAttribute('aria-label', `Preview ${title} in 3D`);
    button.setAttribute('aria-pressed', 'false');
    button.title = 'Preview in 3D; select again to close';
    button.textContent = '3D';
    card.append(button);
    const label = document.createElement('span');
    label.className = 'studio-peek-label';
    label.setAttribute('aria-hidden', 'true');
    label.textContent = 'Explore in 3D ↗';
    image.append(label);
    function schedule() {
      window.clearTimeout(peekCloseTimer);
      if (!automaticAllowed() || !withinAutomaticBudget || activePeek?.card === card || peekPendingCard === card) return;
      cancelScheduled();
      peekPendingCard = card;
      peekOpenTimer = window.setTimeout(() => {
        peekPendingCard = null;
        if (automaticAllowed() && withinAutomaticBudget && !card.hidden && (card.matches(':hover') || card.contains(document.activeElement))) mount(card, button, image, work, title);
      }, 350);
    }
    card.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') schedule(); });
    card.addEventListener('pointerleave', () => leave(card));
    card.addEventListener('focusin', schedule);
    card.addEventListener('focusout', event => { if (!card.contains(event.relatedTarget)) leave(card); });
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      cancelScheduled();
      if (activePeek?.card === card && activePeek.pinned) closePeek();
      else mount(card, button, image, work, title, true);
    });
  }
  }
  enhancePeekCards = enhance;
  enhance();
  window.addEventListener('message', event => {
    const request = activePeek;
    if (!request || event.origin !== location.origin || event.source !== request.frame.contentWindow || !event.data || typeof event.data !== 'object' || event.data.work !== request.work) return;
    if (event.data.type === 'atrium-studio-peek-unavailable') { fail(request); return; }
    if (event.data.type !== 'atrium-studio-peek-ready') return;
    request.ready = true;
    window.clearTimeout(request.timeout);
    request.frame.classList.add('is-ready');
    request.card.classList.add('is-studio-live');
  });
  reducedMotion.addEventListener('change', () => { cancelScheduled(); if (reducedMotion.matches && activePeek && !activePeek.pinned) closePeek(); });
  navigator.connection?.addEventListener('change', () => { if (navigator.connection.saveData) { cancelScheduled(); if (activePeek && !activePeek.pinned) closePeek(); } });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { cancelScheduled(); closePeek(); } });
  window.addEventListener('pagehide', () => { cancelScheduled(); closePeek(); });
}

initializePeeks();

}
