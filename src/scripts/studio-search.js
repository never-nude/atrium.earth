import { artworkPreviewPath } from '../lib/artwork-preview.mjs';
import { distinctObjects } from '../lib/related-records.mjs';
import { withBase } from '../lib/urls';
import { normalizeCollectionText, unpackCollectionIndex } from '../lib/collection-window.mjs';

// Search is opt-in. On browse pages reuse the edition already checked for the grid.
let pendingIndex;
export function collectionIndex() {
  if (!pendingIndex) {
    const explorer = document.querySelector('[data-studio-index-url]');
    const url = explorer?.dataset.studioIndexUrl || withBase('/collection/data/index.json');
    pendingIndex = fetch(url, { credentials: 'same-origin', cache: 'no-cache' })
      .then(response => {
        if (!response.ok) throw new Error('Collection index unavailable');
        return response.json();
      }).then(payload => {
        if (explorer && payload.revision !== explorer.dataset.studioRevision) throw new Error('Collection edition changed');
        return unpackCollectionIndex(payload);
      }).catch(error => {
        pendingIndex = undefined;
        throw error;
      });
  }
  return pendingIndex;
}

// Share the collection's accent folding and all-terms matching. Put exact titles
// ahead of caption matches, keeping the catalogue order for equally good hits.
function suggestions(records, query) {
  const terms = query.split(' ');
  const groups = [[], [], [], [], []];
  for (const work of records) {
    if (!terms.every(term => work.search.includes(term))) continue;
    const title = normalizeCollectionText(work.title);
    const rank = title === query ? 0 : title.startsWith(query) ? 1 :
      terms.every(term => title.includes(term)) ? 2 :
      normalizeCollectionText(work.makerLabel).includes(query) ? 3 : 4;
    groups[rank].push(work);
  }
  return groups.flat();
}

export function initializeGlobalSearch() {
  const dialog = document.createElement('dialog');
  dialog.className = 'studio-search-dialog';
  dialog.dataset.studioSearchDialog = '';
  dialog.setAttribute('aria-labelledby', 'studio-search-title');
  dialog.innerHTML = `
    <button type="button" class="studio-search-close" aria-label="Close search">×</button>
    <h2 id="studio-search-title">Search the collection</h2>
    <form class="studio-search-form" method="get">
      <input id="studio-global-search" type="search" name="q" placeholder="Title, maker, place…" aria-label="Search works, makers and places" autocomplete="off" enterkeyhint="search">
      <button type="submit">Search</button>
    </form>
    <p class="studio-search-hint" role="status"></p>
    <div class="studio-search-results"></div>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const input = dialog.querySelector('input');
  const hint = dialog.querySelector('.studio-search-hint');
  const results = dialog.querySelector('.studio-search-results');
  form.action = withBase('/collection/');
  let previousFocus;
  let timer;
  let request = 0;

  function browse(query) {
    const link = document.createElement('a');
    link.href = form.action + '?' + new URLSearchParams({ q: query });
    return link;
  }

  function update() {
    clearTimeout(timer);
    const version = ++request;
    const value = input.value.trim();
    const query = normalizeCollectionText(value);
    results.replaceChildren();
    if (query.length < 2) {
      hint.textContent = 'Try a search';
      for (const term of ['Michelangelo', 'Ancient Egypt', 'Bronze', 'Rodin']) {
        const link = browse(term);
        link.textContent = term;
        link.className = 'studio-search-example';
        results.append(link);
      }
      return;
    }
    hint.textContent = 'Finding works…';
    timer = setTimeout(async () => {
      try {
        const records = await collectionIndex();
        if (request !== version) return;
        const matches = suggestions(records, query);
        const count = matches.length.toLocaleString('en-US');
        hint.textContent = matches.length ? `${count} matching ${matches.length === 1 ? 'work' : 'works'}` : 'No matching works. Try a different title, maker or material.';
        const previews = distinctObjects(matches).slice(0, 4);
        for (const work of previews) {
          const link = document.createElement('a');
          link.href = withBase(`/works/${work.slug}/`);
          const image = new Image(44, 52);
          image.alt = '';
          image.src = withBase(artworkPreviewPath(work.slug));
          const caption = document.createElement('span');
          const title = document.createElement('strong');
          title.textContent = work.title;
          caption.append(title, work.makerLabel);
          link.append(image, caption);
          results.append(link);
        }
        if (matches.length > previews.length) {
          const all = browse(value);
          all.textContent = `See all ${count} works →`;
          all.className = 'studio-search-all';
          results.append(all);
        }
      } catch {
        if (request === version) hint.textContent = 'Previews unavailable. Press Search to open the collection.';
      }
    }, 140);
  }

  function open(trigger) {
    if (dialog.open) { input.focus(); return; }
    if (document.querySelector('dialog[open]') || document.fullscreenElement || document.querySelector('[data-viewer-expanded]')) return;
    previousFocus = trigger || document.activeElement;
    input.value = document.querySelector('[data-v3-search]')?.value || new URLSearchParams(location.search).get('q') || '';
    dialog.showModal();
    input.focus();
    input.select();
    update();
  }

  input.addEventListener('input', update);
  form.addEventListener('submit', () => { input.value = input.value.trim(); });
  dialog.querySelector('.studio-search-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [input, ...results.querySelectorAll('a')];
      const current = items.indexOf(document.activeElement);
      if (current < 0 || items.length === 1) return;
      event.preventDefault();
      items[(current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    request++;
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  document.querySelectorAll('[data-studio-search]').forEach(trigger => {
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open(trigger);
    });
  });
  document.addEventListener('keydown', event => {
    if (event.repeat || event.altKey || event.defaultPrevented) return;
    const command = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
    const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
    if (command || (event.key === '/' && !event.metaKey && !event.ctrlKey && !typing)) {
      event.preventDefault();
      open();
    }
  });
}
