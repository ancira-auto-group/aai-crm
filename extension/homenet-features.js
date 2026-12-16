/**
 * Vehicle features for HomeNet IOL (homenetiol.com only).
 * Select a vehicle's year, make and model (and trim, if it's there) on a vehicle page:
 * a panel opens by itself and shows the link to the Edmunds trims page and the vehicle's key features, picked by the AI from that
 * page using the admins' priority list (the "Vehicle features" prompt on the admin page).
 * Vehicle text helpers (aaiParseVehicle...) come from vehicle.js, loaded just before this file.
 */

(() => {
  const SELECTION_DEBOUNCE_MS = 100; // Only runs once a selection is finished, so this can be short
  const FRAME_SCAN_INTERVAL_MS = 1500;
  const MAX_SELECTION_CHARS = 120; // A year, make, model and trim; longer selections are something else
  const NEARBY_TEXT_CHARS = 6000; // Text around the selection sent to find the trim
  const FIELD_TEXT_CHARS = 5000; // The page's filled-in form fields (Trim: LE ...) sent for the same reason
  const OWN_UI_SELECTOR = '.aai-hn-panel';
  const MAX_REMEMBERED = 50; // Results kept for this page, so selecting a vehicle again doesn't ask twice
  const SKIPPED_INPUT_TYPES = new Set(['hidden', 'password', 'file', 'button', 'submit', 'reset', 'image']);

  let selectionTimeout = null;
  let panel = null;
  let shownText = ''; // The selection the open panel is for
  const remembered = new Map(); // selection text -> { edmunds, result }
  let runId = 0; // Results from an earlier lookup are ignored once a new one starts or the panel closes
  const watchedDocs = new WeakSet();

  /* ---------- talking to the background worker ---------- */

  /** Resolves with the reply's data; rejects with an Error carrying the server's code */
  function send(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError || !response) {
            reject(new Error('The extension was updated. Reload this page and try again'));
          } else if (!response.ok) {
            reject(Object.assign(new Error(response.error || 'Something went wrong'), { code: response.code }));
          } else {
            resolve(response.data);
          }
        });
      } catch {
        reject(new Error('The extension was updated. Reload this page and try again'));
      }
    });
  }

  /* ---------- selection ---------- */

  function watchDocument(doc) {
    if (watchedDocs.has(doc)) {
      return;
    }
    watchedDocs.add(doc);
    // When a selection is finished (mouse released, or Shift+arrows let go), not while it's being dragged
    doc.addEventListener('mouseup', onMouseUp);
    doc.addEventListener('keyup', onKeyUp);
  }

  /** The page plus its same-origin iframes */
  function accessibleDocuments(root = document, docs = []) {
    docs.push(root);
    for (const iframe of root.querySelectorAll('iframe')) {
      try {
        if (iframe.contentDocument?.documentElement) {
          accessibleDocuments(iframe.contentDocument, docs);
        }
      } catch {
        // Cross-origin iframe
      }
    }
    return docs;
  }

  function scanFrames() {
    accessibleDocuments().forEach(watchDocument);
  }

  function onMouseUp(event) {
    if (event.target?.closest?.(OWN_UI_SELECTOR)) {
      return;
    }
    scheduleCheck();
  }

  function onKeyUp(event) {
    if (event.key === 'Shift' || event.shiftKey) {
      scheduleCheck();
    }
  }

  function scheduleCheck() {
    clearTimeout(selectionTimeout);
    selectionTimeout = setTimeout(checkSelection, SELECTION_DEBOUNCE_MS);
  }

  function selectedInField(el) {
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) {
      return '';
    }
    try {
      return el.value.substring(el.selectionStart, el.selectionEnd);
    } catch {
      return ''; // Input types without a text selection
    }
  }

  /**
   * The current selection, wherever it is: { text, doc, iframe, anchor, rect }.
   * anchor is the element the selection sits in; rect is in the top window's coordinates.
   */
  function getActiveSelection() {
    for (const doc of accessibleDocuments()) {
      const field = doc.activeElement;
      let text = selectedInField(field);
      let anchor = field;
      let rect = null;
      if (text.trim()) {
        rect = field.getBoundingClientRect();
      } else {
        const selection = doc.getSelection?.();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
          continue;
        }
        text = selection.toString();
        const node = selection.getRangeAt(0).commonAncestorContainer;
        anchor = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        rect = selection.getRangeAt(0).getBoundingClientRect();
      }
      if (!text.trim() || anchor?.closest?.(OWN_UI_SELECTOR)) {
        continue;
      }
      // Shift a rect from inside an iframe to where it shows in the top window
      let { top, bottom, left } = rect;
      for (let view = doc.defaultView; view && view !== window && view.frameElement; view = view.parent) {
        const frameRect = view.frameElement.getBoundingClientRect();
        top += frameRect.top;
        bottom += frameRect.top;
        left += frameRect.left;
      }
      return { text: text.replace(/\s+/g, ' ').trim(), doc, anchor, rect: { top, bottom, left } };
    }
    return null;
  }

  /** Open the panel by itself when the selection reads as a vehicle, once per selection */
  function checkSelection() {
    const active = getActiveSelection();
    if (!active || active.text.length > MAX_SELECTION_CHARS || active.text === shownText || !aaiParseVehicle(active.text)) {
      return;
    }
    start();
  }

  /* ---------- what the page says about the vehicle ---------- */

  function labelFor(el) {
    const text = el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.placeholder || el.name || el.id || '';
    return text.replace(/\s+/g, ' ').trim().slice(0, 60);
  }

  /** Filled-in form fields as "Label: value" lines. A vehicle page is mostly a form, and page text leaves field values out. */
  function fieldLines(doc) {
    const lines = [];
    let length = 0;
    for (const el of doc.querySelectorAll('input, select, textarea')) {
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (SKIPPED_INPUT_TYPES.has(type)) {
        continue;
      }
      let value;
      if (el.tagName === 'SELECT') {
        value = [...el.selectedOptions].map((option) => option.text.trim()).filter(Boolean).join(', ');
      } else if (type === 'checkbox' || type === 'radio') {
        value = el.checked ? 'yes' : '';
      } else {
        value = el.value;
      }
      value = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const label = labelFor(el);
      if (!value || !label) {
        continue;
      }
      const line = `${label}: ${value}`;
      length += line.length + 1;
      if (length > FIELD_TEXT_CHARS) {
        break;
      }
      lines.push(line);
    }
    return lines;
  }

  /**
   * Text for the AI to find the trim in when it wasn't selected: what's written around the selection
   * (the vehicle's own block, when the page lists several), then the page's filled-in fields.
   */
  function pageTextNear(active) {
    let container = active.anchor;
    while (container?.parentElement && (container.parentElement.innerText || '').length <= NEARBY_TEXT_CHARS) {
      container = container.parentElement;
    }
    const nearby = (container?.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, NEARBY_TEXT_CHARS);
    const fields = fieldLines(active.doc);
    return [
      document.title && `Page title: ${document.title}`,
      nearby && `Text around the selection:\n${nearby}`,
      fields.length && `Form fields on the page:\n${fields.join('\n')}`
    ].filter(Boolean).join('\n\n');
  }

  /* ---------- panel ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function closePanel() {
    runId++;
    shownText = '';
    panel?.remove();
    panel = null;
  }

  /** Open an empty panel titled with the vehicle; returns its body element */
  function openPanel(title) {
    closePanel();
    panel = el('div', 'aai-hn-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Vehicle features');

    const header = el('div', 'aai-hn-header');
    const heading = el('div', 'aai-hn-heading');
    heading.append(el('div', 'aai-hn-eyebrow', 'Vehicle features'), el('div', 'aai-hn-title', title));
    const close = el('button', 'aai-hn-close', '×');
    close.type = 'button';
    close.title = 'Close (Esc)';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', closePanel);
    header.append(heading, close);

    const body = el('div', 'aai-hn-body');
    panel.append(header, body);
    document.body.appendChild(panel);
    return body;
  }

  function setTitle(text) {
    const title = panel?.querySelector('.aai-hn-title');
    if (title) {
      title.textContent = text;
    }
  }

  function statusRow(text) {
    const row = el('div', 'aai-hn-status');
    row.setAttribute('role', 'status');
    row.append(el('span', 'aai-hn-spinner'), el('span', '', text));
    return row;
  }

  /** A link that can only go to Edmunds */
  function edmundsLink(url, text) {
    const link = el('a', 'aai-hn-link', text || url.replace(/^https:\/\/www\./, ''));
    if (/^https:\/\/www\.edmunds\.com\//.test(url)) {
      link.href = url;
    }
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function linkBlock(url) {
    const block = el('div', 'aai-hn-linkblock');
    block.append(el('div', 'aai-hn-label', 'Edmunds trims page'), edmundsLink(url));
    return block;
  }

  function showError(body, message, { settings = false } = {}) {
    body.querySelector('.aai-hn-status')?.remove();
    const box = el('div', 'aai-hn-error', message);
    box.setAttribute('role', 'alert');
    body.appendChild(box);
    if (settings) {
      const open = el('button', 'aai-hn-btn aai-hn-primary', 'Open settings');
      open.type = 'button';
      open.addEventListener('click', () => {
        send({ action: 'openOptions' }).catch(() => {});
        closePanel();
      });
      body.appendChild(open);
    }
  }

  function showFeatures(body, result) {
    body.querySelector('.aai-hn-status')?.remove();

    const trimText = {
      selection: `Trim: ${result.trim} (from your selection)`,
      page: `Trim: ${result.trim} (read from this page)`
    }[result.trim ? result.trimSource : 'unknown'] ||
      (result.trim ? `Trim: ${result.trim}` : 'Trim not identified: these are standard on every trim');
    body.appendChild(el('div', result.trim ? 'aai-hn-trim' : 'aai-hn-trim aai-hn-warn', trimText));

    if (result.features.length === 0) {
      body.appendChild(el('div', 'aai-hn-empty', 'Nothing from the feature list is standard on this trim.'));
    } else {
      body.appendChild(el('div', 'aai-hn-label', 'Standard features, by priority'));
      const list = el('ol', 'aai-hn-list');
      result.features.forEach((feature) => list.appendChild(el('li', '', feature)));
      body.appendChild(list);
    }
    if (result.note) {
      body.appendChild(el('div', 'aai-hn-note', result.note));
    }
    body.appendChild(el('div', 'aai-hn-fineprint', 'From Edmunds\' list for the trim. Options and packages added to this vehicle aren\'t included.'));

    if (result.features.length) {
      const copy = el('button', 'aai-hn-btn aai-hn-primary', 'Copy list');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(result.features.join('\n'));
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Couldn\'t copy';
        }
        setTimeout(() => { copy.textContent = 'Copy list'; }, 1500);
      });
      body.appendChild(copy);
    }
  }

  /* ---------- the lookup ---------- */

  async function start() {
    const active = getActiveSelection();
    const vehicle = active && active.text.length <= MAX_SELECTION_CHARS ? aaiParseVehicle(active.text) : null;
    if (!vehicle) {
      const body = openPanel('Select a vehicle');
      showError(body, 'Select the vehicle\'s year, make and model first, for example "2019 Toyota Corolla LE".');
      return;
    }
    const pageText = pageTextNear(active);
    const body = openPanel(`${vehicle.year} ${vehicle.make} ${vehicle.words.join(' ')}`);
    shownText = active.text;
    const id = runId;
    const stale = () => id !== runId;

    const known = remembered.get(active.text);
    if (known) {
      setTitle(`${vehicle.year} ${vehicle.make} ${known.edmunds.model}`);
      body.appendChild(linkBlock(known.edmunds.url));
      showFeatures(body, known.result);
      return;
    }

    try {
      const status = await send({ action: 'getStatus' });
      if (stale()) {
        return;
      }
      if (!status.signedIn || status.mustChangePassword) {
        showError(body, status.signedIn
          ? 'Set a new password in the extension settings first.'
          : 'Sign in to AAI in the extension settings first.', { settings: true });
        return;
      }

      body.appendChild(statusRow('Finding the Edmunds trims page…'));
      const finish = (edmunds, result) => {
        body.querySelector('.aai-hn-status')?.remove();
        setTitle(`${vehicle.year} ${vehicle.make} ${edmunds.model}`);
        if (!body.querySelector('.aai-hn-linkblock')) {
          body.appendChild(linkBlock(edmunds.url));
        }
        showFeatures(body, result);
        remembered.set(active.text, { edmunds: { model: edmunds.model, url: edmunds.url }, result });
        if (remembered.size > MAX_REMEMBERED) {
          remembered.delete(remembered.keys().next().value);
        }
      };
      const askServer = (edmunds, extra) => send({
        action: 'vehicleFeatures',
        vehicle: { year: vehicle.year, make: vehicle.make, model: edmunds.model, trim: edmunds.trim },
        selection: active.text,
        pageText,
        edmundsUrl: edmunds.url,
        rooftopId: status.lastStoreId,
        ...extra
      });

      // A vehicle like one looked up before: the Edmunds page is already known, and the server may
      // remember the answer, so nothing needs reading. Any failure here just means the full lookup below.
      const knownPage = await send({ action: 'edmundsTrims', vehicle, knownOnly: true }).catch(() => null);
      if (stale()) {
        return;
      }
      if (knownPage?.found) {
        const quick = await askServer(knownPage, { cacheOnly: true }).catch(() => null);
        if (stale()) {
          return;
        }
        if (quick && !quick.miss) {
          finish(knownPage, quick);
          return;
        }
      }

      const edmunds = await send({ action: 'edmundsTrims', vehicle });
      if (stale()) {
        return;
      }
      body.querySelector('.aai-hn-status')?.remove();

      if (!edmunds.found) {
        showError(body, edmunds.blocked
          ? 'Edmunds didn\'t let the extension read its page. Open it yourself:'
          : `Edmunds has no trims page for a ${vehicle.year} ${vehicle.make} ${vehicle.words.join(' ')}. Check the model name, or look it up:`);
        if (edmunds.blocked && edmunds.triedUrl) {
          body.appendChild(edmundsLink(edmunds.triedUrl));
        } else {
          body.appendChild(edmundsLink(edmunds.makeUrl, `All ${vehicle.make} models on Edmunds`));
        }
        return;
      }

      setTitle(`${vehicle.year} ${vehicle.make} ${edmunds.model}`);
      body.append(linkBlock(edmunds.url), statusRow('Reading the trims and picking features…'));

      const result = await askServer(edmunds, { edmundsText: edmunds.text });
      if (stale()) {
        return;
      }
      finish(edmunds, result);
    } catch (error) {
      if (stale()) {
        return;
      }
      const signedOut = error.code === 'signed_out' || error.code === 'password_change_required';
      showError(body, signedOut ? 'Sign in to AAI in the extension settings first.' : `${error.message.replace(/\.$/, '')}.`, { settings: signedOut });
    }
  }

  /* ---------- init ---------- */

  watchDocument(document);
  scanFrames();
  setInterval(scanFrames, FRAME_SCAN_INTERVAL_MS);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel) {
      closePanel();
    }
  }, true);

  // Alt+Shift+F arrives from the background worker (chrome.commands)
  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'featuresShortcut') {
      start();
    }
  });

  console.log('AAI CRM Extension: HomeNet vehicle features ready');
})();
