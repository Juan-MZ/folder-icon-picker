// @ts-check
(function () {
  // @ts-ignore: provided by VS Code
  const vscode = acquireVsCodeApi();
  const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const data = JSON.parse(byId('data').textContent || '{}');
  const grid = byId('grid');
  const preview = byId('preview');
  const search = /** @type {HTMLInputElement} */ (byId('search'));

  /** @param {any} glyph @param {string} [className] */
  function draw(glyph, className) {
    let element;
    if (glyph.kind === 'image') {
      element = document.createElement('img');
      element.loading = 'lazy';
      element.alt = '';
      element.draggable = false;
      element.src = glyph.src;
    } else {
      element = document.createElement('span');
      if (glyph.kind === 'mask') {
        element.classList.add('mask');
        element.style.mask = `url("${glyph.src}") center / contain no-repeat`;
      } else {
        element.classList.add('font');
        element.textContent = glyph.character;
        element.style.fontFamily = glyph.family ? `"${glyph.family}"` : '';
        element.style.color = glyph.color || '';
      }
    }
    if (className) {
      element.classList.add(className);
    }
    return element;
  }

  /** @param {any} icon */
  function drawClosed(icon) {
    return icon.light ? [draw(icon.closed, 'for-dark'), draw(icon.light, 'for-light')] : [draw(icon.closed)];
  }

  /** Themes by id, in the order in which they arrived. The active one is always first. */
  const themes = new Map();
  let selected = data.active;
  /** @type {any[]} */
  let tiles = [];
  /** @type {HTMLElement[]} */
  let headings = [];
  const tabs = byId('tabs');
  const variant = byId('variant');
  const variantSelect = /** @type {HTMLSelectElement} */ (variant.querySelector('select'));

  /** @returns {any} */
  function currentIcon() {
    const theme = data.current && themes.get(data.current.themeId);
    return theme && theme.icons.find((/** @type {any} */ icon) => icon.id === data.current.iconId);
  }

  function showPreview(/** @type {any} */ icon) {
    preview.replaceChildren(...(icon ? drawClosed(icon) : []));
  }

  const chosen = (/** @type {string} */ name) =>
    /** @type {HTMLInputElement | null} */ (document.querySelector(`input[name=${name}]:checked`))?.value;

  /** @param {any} theme */
  function addTheme(theme) {
    for (const icon of theme.icons) {
      icon.text = [icon.label, icon.id, ...icon.usedBy].join(' ').toLowerCase();
    }
    for (const font of theme.fonts) {
      const face = new FontFace(`"${font.family}"`, font.source);
      document.fonts.add(face);
      face.load().catch(() => undefined);
    }
    themes.set(theme.id, theme);
  }

  /** @param {any} icon @param {boolean} recent */
  function makeTile(icon, recent) {
    const isCurrent = icon === currentIcon();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon';
    button.tabIndex = -1;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(isCurrent));
    button.title = icon.usedBy.length ? `${icon.label}: ${icon.usedBy.slice(0, 12).join(', ')}` : icon.label;
    if (isCurrent) {
      button.setAttribute('aria-label', `${icon.label}, ${data.strings.current}`);
    }

    const closed = document.createElement('span');
    closed.className = 'glyph closed';
    closed.append(...drawClosed(icon));
    button.append(closed);
    if (icon.open) {
      const open = document.createElement('span');
      open.className = 'glyph open';
      open.append(draw(icon.open));
      button.append(open);
    }
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = icon.label;
    button.append(name);

    const themeId = selected.id;
    button.addEventListener('click', () => {
      vscode.postMessage({ type: 'apply', themeId, id: icon.id, scope: chosen('scope'), reach: chosen('reach') });
    });
    button.addEventListener('mouseenter', () => showPreview(icon));
    button.addEventListener('focus', () => showPreview(icon));
    return { button, recent, text: icon.text };
  }

  /** @param {string} text */
  function makeHeading(text) {
    const heading = document.createElement('h2');
    heading.textContent = text;
    return heading;
  }

  /** @param {any} theme */
  function selectTheme(theme) {
    selected = theme;
    const recentTiles = theme.recent
      .map((/** @type {string} */ id) => theme.icons.find((/** @type {any} */ icon) => icon.id === id))
      .filter(Boolean)
      .map((/** @type {any} */ icon) => makeTile(icon, true));
    const allTiles = theme.icons.map((/** @type {any} */ icon) => makeTile(icon, false));
    tiles = [...recentTiles, ...allTiles];
    headings = recentTiles.length ? [makeHeading(data.strings.recent), makeHeading(data.strings.all)] : [];
    const buttons = (/** @type {any[]} */ list) => list.map((tile) => tile.button);
    grid.replaceChildren(
      ...headings.slice(0, 1), ...buttons(recentTiles), ...headings.slice(1), ...buttons(allTiles),
    );
    window.scrollTo(0, 0);

    const variants = [...themes.values()].filter((other) => other.extensionId === theme.extensionId);
    variant.hidden = variants.length < 2;
    variantSelect.replaceChildren(...variants.map((other) => new Option(other.label, other.id, false, other === theme)));
    filter();
  }

  /** One tab per extension. Each stands for the variant in view, or its first one. */
  function drawTabs() {
    const words = searchWords();
    const byExtension = new Map();
    for (const theme of themes.values()) {
      if (theme.icons.length > 0 && (!byExtension.has(theme.extensionId) || theme === selected)) {
        byExtension.set(theme.extensionId, theme);
      }
    }
    tabs.hidden = byExtension.size < 2;
    const focused = tabs.contains(document.activeElement);
    tabs.replaceChildren(
      ...[...byExtension.values()].map((theme) => {
        const isSelected = theme === selected;
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(isSelected));
        tab.setAttribute('aria-controls', 'grid');
        tab.tabIndex = isSelected ? 0 : -1;
        tab.textContent = theme.extensionLabel;
        if (words.length) {
          const matches = theme.icons.filter((/** @type {any} */ icon) => hasWords(icon.text, words)).length;
          const badge = document.createElement('span');
          badge.className = 'matches';
          badge.textContent = String(matches);
          tab.append(badge);
          tab.classList.toggle('none', matches === 0);
        }
        tab.addEventListener('click', () => selectTheme(theme));
        return tab;
      }),
    );
    if (focused) {
      /** @type {HTMLElement | null} */ (tabs.querySelector('[aria-selected=true]'))?.focus();
    }
  }

  const visible = () => tiles.filter((tile) => !tile.button.hidden).map((tile) => tile.button);
  const searchWords = () => search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const hasWords = (/** @type {string} */ text, /** @type {string[]} */ words) => words.every((word) => text.includes(word));

  function filter() {
    const words = searchWords();
    for (const tile of tiles) {
      tile.button.hidden = (tile.recent && words.length > 0) || !hasWords(tile.text, words);
      tile.button.tabIndex = -1;
    }
    for (const heading of headings) {
      heading.hidden = words.length > 0;
    }
    const shown = visible();
    const first = shown.find((button) => button.getAttribute('aria-selected') === 'true') || shown[0];
    if (first) {
      first.tabIndex = 0;
    }
    byId('empty').hidden = shown.length > 0;
    byId('count').textContent = words.length
      ? data.strings.matches.replace('{0}', String(shown.length)).replace('{1}', String(selected.icons.length))
      : data.strings.count.replace('{0}', String(selected.icons.length));
    drawTabs();
  }

  /** @param {HTMLElement | undefined} button */
  function focusTile(button) {
    if (!button) {
      return;
    }
    for (const other of visible()) {
      other.tabIndex = -1;
    }
    button.tabIndex = 0;
    button.focus();
    button.scrollIntoView({ block: 'nearest' });
  }

  tabs.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (step) {
      const all = /** @type {HTMLElement[]} */ ([...tabs.children]);
      const index = all.indexOf(/** @type {any} */ (document.activeElement));
      event.preventDefault();
      all[(index + step + all.length) % all.length]?.click();
    }
  });
  variantSelect.addEventListener('change', () => selectTheme(themes.get(variantSelect.value)));
  grid.addEventListener('mouseleave', () => showPreview(currentIcon()));

  window.addEventListener('message', ({ data: message }) => {
    if (message.type !== 'theme') {
      return;
    }
    addTheme(message.theme);
    if (selected.icons.length === 0 || message.theme.extensionId === selected.extensionId) {
      // The active theme has no folders, or this is another variant of the tab in view.
      selectTheme(selected.icons.length === 0 ? message.theme : selected);
    } else {
      drawTabs();
    }
    showPreview(currentIcon());
  });

  grid.addEventListener('keydown', (event) => {
    const shown = visible();
    const index = shown.indexOf(/** @type {any} */ (document.activeElement));
    if (index < 0) {
      return;
    }
    let next;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      next = shown[index + (event.key === 'ArrowLeft' ? -1 : 1)];
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      next = neighbour(shown, index, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'Home' || event.key === 'End') {
      next = shown[event.key === 'Home' ? 0 : shown.length - 1];
    } else {
      return;
    }
    event.preventDefault();
    if (next) {
      focusTile(next);
    } else if (event.key === 'ArrowUp') {
      search.focus();
    }
  });

  /**
   * Tile in the same column of the next or previous row.
   * @param {HTMLElement[]} shown @param {number} index @param {number} step
   */
  function neighbour(shown, index, step) {
    const start = /** @type {HTMLElement} */ (shown[index]);
    let row;
    let best;
    for (let i = index + step; shown[i]; i += step) {
      const tile = /** @type {HTMLElement} */ (shown[i]);
      if (tile.offsetTop === start.offsetTop) {
        continue;
      }
      row ??= tile.offsetTop;
      if (tile.offsetTop !== row) {
        break;
      }
      if (!best || Math.abs(tile.offsetLeft - start.offsetLeft) < Math.abs(best.offsetLeft - start.offsetLeft)) {
        best = tile;
      }
    }
    return best;
  }

  search.addEventListener('input', filter);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusTile(visible()[0]);
    } else if (event.key === 'Enter' && search.value.trim()) {
      visible()[0]?.click();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      vscode.postMessage({ type: 'close' });
    }
  });
  byId('restore').addEventListener('click', () => vscode.postMessage({ type: 'restore', reach: chosen('reach') }));

  addTheme(data.active);
  selectTheme(data.active);
  showPreview(currentIcon());
  search.focus();
  vscode.postMessage({ type: 'ready' });
})();
