/**
 * Rate Dwight's sent messages inside VinSolutions (thumbs up / down, optional "What should Dwight have said?").
 *
 * Separate from content.js (Enhance/Reply) and self-contained: it does nothing unless the server turns the
 * feature on for the signed-in person, and any error here stays here. It only reads the CRM page: it never
 * clicks, types or changes anything VinSolutions owns, and only adds its own small control next to:
 *   - an outgoing text in the texting frame: .sms__user with a numeric id (the VinSolutions message id)
 *   - an outbound email row in Notes & History (AutoLeadMessageID, Email-Communication, Outbound)
 * Controls appear only after the server confirms (via Dwight) that the exact message is a verified Dwight send.
 * Only ids leave the page: dealer id, customer id, channel and message id. Never message text.
 */
(() => {
  'use strict';

  const ROOT_CLASS = 'aai-dw-feedback';
  const STYLE_ID = 'aai-dw-feedback-style';
  const FRAME_SCAN_MS = 1500;
  const MUTATION_DEBOUNCE_MS = 250;
  const LOOKUP_BATCH = 50;
  const LOOKUP_RETRY_MS = 60000;
  const MAX_SUGGESTION = 2000;
  const MAX_TAG_SCAN = 200;

  const SMS_SELECTOR = '.sms__user[id]';
  const EMAIL_SELECTOR = '.notes-and-history-item[data-unique-identifier-type="AutoLeadMessageID"][data-direction="Outbound"]';
  const EMAIL_TAG = /\bEmail-Communication\b/;
  const DIGITS = /^\d{1,20}$/;

  let enabled = false;
  let userId = null;
  let epoch = 0; // Bumped on sign-in/out or user change: late answers for an older epoch are ignored
  let scanTimer = null;

  // Per context (`${epoch}|${userId}|${dealerId}|${customerId}`): Map(messageKey -> entry)
  //   entry: { status: 'pending' | 'none' | 'match' | 'error', retryAt, ref, vote, correctedText,
  //            saving, error, suggestionOpen, suggestionSaving, suggestionError, suggestionSaved, draft }
  const contexts = new Map();
  // Per document: { observer, timer, ctxKey, placed: Map(messageKey -> { el, control }) }
  const docs = new Map();

  /* ---------- start-up ---------- */

  function start() {
    refreshStatus();
    // Sign-in, sign-out and account refreshes (which carry the feature flag) all go through storage
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.auth_token || changes.account)) {
        refreshStatus();
      }
    });
  }

  function refreshStatus() {
    send({ action: 'getStatus' }).then((status) => {
      const nowEnabled = !!(status?.signedIn && !status.mustChangePassword && status.features?.dwightFeedback && status.user?.id);
      const nowUser = nowEnabled ? status.user.id : null;
      if (nowEnabled === enabled && nowUser === userId) {
        return;
      }
      resetAll();
      enabled = nowEnabled;
      userId = nowUser;
      if (enabled) {
        scanTimer = setInterval(safe(scanFrames), FRAME_SCAN_MS);
        scanFrames();
      }
    }).catch(() => {});
  }

  /** Forget everything and take our controls off every page */
  function resetAll() {
    epoch += 1;
    clearInterval(scanTimer);
    scanTimer = null;
    for (const [doc, state] of docs) {
      state.observer?.disconnect();
      clearTimeout(state.timer);
      removeControls(doc, state);
    }
    docs.clear();
    contexts.clear();
  }

  /** Message the background worker; resolves with data or rejects with { error, code } */
  function send(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError || !response) {
            reject({ error: 'no_response' });
          } else if (response.ok) {
            resolve(response.data);
          } else {
            reject(response);
          }
        });
      } catch (error) {
        reject({ error: String(error) }); // Extension reloaded: this page's script is orphaned
      }
    });
  }

  /** Run fn, never letting an error escape into the page or the rest of the extension */
  function safe(fn) {
    return (...args) => {
      try {
        return fn(...args);
      } catch (error) {
        console.warn('AAI CRM Extension: Dwight feedback', error);
      }
    };
  }

  /* ---------- documents and context ---------- */

  /** The page plus same-origin iframes, recursively */
  function accessibleDocuments(root = document, list = []) {
    list.push(root);
    for (const iframe of root.querySelectorAll('iframe')) {
      try {
        const doc = iframe.contentDocument;
        if (doc && doc.documentElement) {
          accessibleDocuments(doc, list);
        }
      } catch {
        // Cross-origin iframe
      }
    }
    return list;
  }

  function scanFrames() {
    if (!enabled) {
      return;
    }
    const live = new Set(accessibleDocuments());
    for (const [doc, state] of docs) {
      if (!live.has(doc)) {
        state.observer?.disconnect();
        clearTimeout(state.timer);
        docs.delete(doc);
      }
    }
    for (const doc of live) {
      if (!docs.has(doc)) {
        if (!doc.querySelector(`${SMS_SELECTOR}, ${EMAIL_SELECTOR}`) && !looksRelevant(doc)) {
          continue; // Most CRM frames have nothing for us; check them again next scan
        }
        watch(doc);
      }
      scanDocument(doc);
    }
  }

  /** Texting and Notes & History frames, even before their messages have loaded */
  function looksRelevant(doc) {
    return /VinWFETextingBase|NotesAndHistory|notes-and-history/i.test(doc.location?.href || '') ||
      !!doc.querySelector('.sms__container, .notes-and-history-item');
  }

  function watch(doc) {
    const state = { observer: null, timer: null, ctxKey: null, placed: new Map() };
    docs.set(doc, state);
    if (doc.body) {
      state.observer = new MutationObserver(() => {
        clearTimeout(state.timer);
        state.timer = setTimeout(safe(() => scanDocument(doc)), MUTATION_DEBOUNCE_MS);
      });
      state.observer.observe(doc.body, { childList: true, subtree: true });
    }
  }

  /**
   * Dealer and customer ids from the URLs of this frame and the frames around it (closest first).
   * The texting frame's own URL carries both; for Notes & History they come from the customer profile around it.
   */
  function contextFor(doc) {
    let dealerId = null;
    let customerId = null;
    let win = doc.defaultView;
    for (let depth = 0; win && depth < 8 && !(dealerId && customerId); depth += 1) {
      let href = '';
      try {
        href = win.location.href;
      } catch {
        break; // Cross-origin parent
      }
      const params = new URL(href).searchParams;
      for (const [name, value] of params) {
        const lower = name.toLowerCase();
        if (!dealerId && lower === 'dealerid' && DIGITS.test(value)) {
          dealerId = value;
        } else if (!customerId && lower === 'customerid' && DIGITS.test(value)) {
          customerId = value;
        }
      }
      if (win === win.parent) {
        break;
      }
      win = win.parent;
    }
    return dealerId && customerId ? { dealerId, customerId } : null;
  }

  /* ---------- finding Dwight's messages ---------- */

  /** Outgoing texts and outbound emails in a document: [{ key, channel, messageId, el }] */
  function candidates(doc) {
    const found = [];
    const seen = new Set();
    const add = (channel, messageId, el) => {
      const key = `${channel}:${messageId}`;
      if (DIGITS.test(messageId) && !seen.has(key)) {
        seen.add(key);
        found.push({ key, channel, messageId, el });
      }
    };
    for (const el of doc.querySelectorAll(SMS_SELECTOR)) {
      if (!el.closest(`.${ROOT_CLASS}`)) {
        add('sms', el.id, el);
      }
    }
    for (const el of doc.querySelectorAll(EMAIL_SELECTOR)) {
      if (hasEmailTag(el)) {
        add('email', el.getAttribute('data-unique-identifier-value') || '', el);
      }
    }
    return found;
  }

  /** Whether a history row is tagged Email-Communication (in an attribute, class or tag label) */
  function hasEmailTag(item) {
    const els = [item, ...[...item.querySelectorAll('*')].slice(0, MAX_TAG_SCAN)];
    for (const el of els) {
      for (const attr of el.attributes) {
        if (EMAIL_TAG.test(attr.value)) {
          return true;
        }
      }
      if (el.childElementCount === 0 && EMAIL_TAG.test(el.textContent || '')) {
        return true;
      }
    }
    return false;
  }

  function scanDocument(doc) {
    const state = docs.get(doc);
    if (!enabled || !state) {
      return;
    }
    const context = contextFor(doc);
    const ctxKey = context ? `${epoch}|${userId}|${context.dealerId}|${context.customerId}` : null;
    if (ctxKey !== state.ctxKey) {
      // Another customer or dealer: drop the old controls; answers for the old one are ignored
      removeControls(doc, state);
      state.ctxKey = ctxKey;
    }
    if (!ctxKey) {
      return; // Not enough context on this page: leave it alone
    }
    if (!contexts.has(ctxKey)) {
      contexts.set(ctxKey, new Map());
    }
    const entries = contexts.get(ctxKey);
    const items = candidates(doc);
    const now = Date.now();

    const toLookUp = [];
    for (const item of items) {
      const entry = entries.get(item.key);
      if (!entry || (entry.status === 'error' && now >= entry.retryAt)) {
        entries.set(item.key, { status: 'pending' });
        toLookUp.push(item);
      }
    }
    if (toLookUp.length) {
      lookUp(ctxKey, context, toLookUp);
    }
    place(doc, state, items, entries);
  }

  function lookUp(ctxKey, context, items) {
    for (let i = 0; i < items.length; i += LOOKUP_BATCH) {
      const batch = items.slice(i, i + LOOKUP_BATCH);
      send({
        action: 'dwightLookup',
        dealerId: context.dealerId,
        customerId: context.customerId,
        items: batch.map(({ channel, messageId }) => ({ channel, messageId }))
      }).then((data) => {
        const entries = contexts.get(ctxKey);
        if (!entries) {
          return; // Context changed while waiting
        }
        const matches = new Map((data?.matches || []).map((m) => [`${m.channel}:${m.messageId}`, m]));
        for (const { key } of batch) {
          const m = matches.get(key);
          entries.set(key, m
            ? { status: 'match', ref: m.responseRef, vote: m.feedback?.vote || null, correctedText: m.feedback?.correctedText || '' }
            : { status: 'none' });
        }
        rescanContext(ctxKey);
      }).catch(() => {
        const entries = contexts.get(ctxKey);
        for (const { key } of batch) {
          entries?.set(key, { status: 'error', retryAt: Date.now() + LOOKUP_RETRY_MS });
        }
      });
    }
  }

  function rescanContext(ctxKey) {
    for (const [doc, state] of docs) {
      if (state.ctxKey === ctxKey) {
        safe(scanDocument)(doc);
      }
    }
  }

  /* ---------- placing controls ---------- */

  function place(doc, state, items, entries) {
    const wanted = new Map();
    for (const item of items) {
      if (entries.get(item.key)?.status === 'match') {
        wanted.set(item.key, item);
      }
    }
    // Remove controls whose message is gone or was re-rendered as a new element
    for (const [key, placed] of state.placed) {
      const item = wanted.get(key);
      if (!item || item.el !== placed.el || !placed.control.isConnected || placed.el.nextElementSibling !== placed.control) {
        placed.control.remove();
        state.placed.delete(key);
      }
    }
    // Stray copies (e.g. a row cloned by the CRM together with our control)
    for (const control of doc.querySelectorAll(`.${ROOT_CLASS}`)) {
      if (![...state.placed.values()].some((p) => p.control === control)) {
        control.remove();
      }
    }
    for (const [key, item] of wanted) {
      if (!state.placed.has(key)) {
        ensureStyle(doc);
        const control = createControl(doc, item, item.el.tagName);
        item.el.after(control);
        state.placed.set(key, { el: item.el, control });
        render(control, entries.get(key));
      }
    }
  }

  function removeControls(doc, state) {
    for (const { control } of state.placed.values()) {
      control.remove();
    }
    state.placed.clear();
    try {
      doc.querySelectorAll(`.${ROOT_CLASS}`).forEach((el) => el.remove());
    } catch {
      // Document gone
    }
  }

  const THUMB_UP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>';
  const THUMB_DOWN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>';

  /**
   * The control, as a sibling right after the message (outside its body and click target).
   * In a list or table it's wrapped in a matching <li> / <tr> so the markup stays valid.
   */
  function createControl(doc, item, tagName) {
    const box = doc.createElement('div');
    box.className = `${ROOT_CLASS}-box ${item.channel === 'sms' ? 'aai-dw-sms' : 'aai-dw-email'}`;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `Rate Dwight's ${item.channel === 'sms' ? 'text' : 'email'}`);
    box.innerHTML = `
      <div class="aai-dw-row">
        <span class="aai-dw-label">Rate Dwight's reply</span>
        <button type="button" class="aai-dw-vote" data-vote="up" aria-pressed="false"
          aria-label="Thumbs up: Dwight's reply was good" title="Good reply">${THUMB_UP}</button>
        <button type="button" class="aai-dw-vote" data-vote="down" aria-pressed="false"
          aria-label="Thumbs down: Dwight's reply needs changes" title="Needs changes">${THUMB_DOWN}</button>
        <span class="aai-dw-status" role="status" aria-live="polite"></span>
        <button type="button" class="aai-dw-link aai-dw-retry" hidden>Retry</button>
        <button type="button" class="aai-dw-link aai-dw-edit" hidden>Edit suggestion</button>
      </div>
      <div class="aai-dw-suggest" hidden>
        <label class="aai-dw-suggest-label">What should Dwight have said?
          <textarea class="aai-dw-text" rows="3" maxlength="${MAX_SUGGESTION}"></textarea>
        </label>
        <div class="aai-dw-row">
          <button type="button" class="aai-dw-save">Save suggestion</button>
          <button type="button" class="aai-dw-link aai-dw-close">Not now</button>
          <span class="aai-dw-suggest-status" role="status" aria-live="polite"></span>
          <button type="button" class="aai-dw-link aai-dw-suggest-retry" hidden>Retry</button>
        </div>
      </div>`;

    let control = box;
    if (tagName === 'TR') {
      control = doc.createElement('tr');
      const cell = doc.createElement('td');
      cell.colSpan = Math.max(1, item.el.cells?.length || 1);
      cell.appendChild(box);
      control.appendChild(cell);
    } else if (tagName === 'LI') {
      control = doc.createElement('li');
      control.appendChild(box);
    }
    control.classList.add(ROOT_CLASS);
    control.dataset.aaiDwKey = item.key;

    // Keep clicks and keys inside our control from reaching the CRM's own row handlers
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'keypress', 'input']) {
      control.addEventListener(type, (event) => event.stopPropagation());
    }

    const ctxKey = docs.get(doc)?.ctxKey;
    const entryOf = () => contexts.get(ctxKey)?.get(item.key);
    const context = contextFor(doc);
    const act = (fn) => (event) => {
      event.preventDefault();
      const entry = entryOf();
      if (entry && context) {
        safe(fn)(entry);
      }
    };

    box.querySelectorAll('.aai-dw-vote').forEach((btn) => {
      btn.addEventListener('click', act((entry) => vote(entry, btn.dataset.vote, item, context, ctxKey)));
    });
    box.querySelector('.aai-dw-retry').addEventListener('click', act((entry) => vote(entry, entry.error, item, context, ctxKey)));
    const text = box.querySelector('.aai-dw-text');
    text.addEventListener('input', () => {
      const entry = entryOf();
      if (entry) {
        entry.draft = text.value;
        entry.suggestionSaved = false;
      }
    });
    const saveSuggestion = act((entry) => suggest(entry, text.value, item, context, ctxKey));
    box.querySelector('.aai-dw-save').addEventListener('click', saveSuggestion);
    box.querySelector('.aai-dw-suggest-retry').addEventListener('click', saveSuggestion);
    box.querySelector('.aai-dw-close').addEventListener('click', act((entry) => {
      entry.suggestionOpen = false;
      update(ctxKey, item.key);
      box.querySelector('.aai-dw-vote[data-vote="down"]').focus();
    }));
    box.querySelector('.aai-dw-edit').addEventListener('click', act((entry) => {
      entry.suggestionOpen = true;
      update(ctxKey, item.key);
      text.focus();
    }));
    return control;
  }

  /** Save a vote. Thumbs down keeps any saved suggestion; thumbs up clears it. */
  function vote(entry, choice, item, context, ctxKey) {
    if (entry.saving || entry.suggestionSaving || (choice !== 'up' && choice !== 'down')) {
      return;
    }
    entry.saving = choice;
    entry.error = null;
    update(ctxKey, item.key);
    save(entry, item, context, choice, choice === 'down' ? entry.correctedText : '').then(() => {
      entry.saving = null;
      if (choice === 'down') {
        entry.suggestionOpen = !entry.correctedText;
      } else {
        entry.suggestionOpen = false;
        entry.suggestionError = false;
      }
      entry.justSaved = true;
      update(ctxKey, item.key);
    }).catch(() => {
      entry.saving = null;
      entry.error = choice;
      update(ctxKey, item.key);
    });
  }

  /** Save "What should Dwight have said?" with the thumbs down already recorded */
  function suggest(entry, value, item, context, ctxKey) {
    const textValue = String(value || '').trim().slice(0, MAX_SUGGESTION);
    if (entry.saving || entry.suggestionSaving || entry.vote !== 'down' || !textValue) {
      return;
    }
    entry.suggestionSaving = true;
    entry.suggestionError = false;
    update(ctxKey, item.key);
    save(entry, item, context, 'down', textValue).then(() => {
      entry.suggestionSaving = false;
      entry.suggestionSaved = true;
      entry.suggestionOpen = false;
      entry.draft = undefined;
      update(ctxKey, item.key);
    }).catch(() => {
      entry.suggestionSaving = false;
      entry.suggestionError = true; // The vote stays as saved; only the suggestion is retried
      update(ctxKey, item.key);
    });
  }

  function save(entry, item, context, choice, correctedText) {
    return send({
      action: 'dwightFeedback',
      responseRef: entry.ref,
      dealerId: context.dealerId,
      customerId: context.customerId,
      channel: item.channel,
      messageId: item.messageId,
      vote: choice,
      correctedText
    }).then((data) => {
      if (!data?.feedback) {
        throw new Error('No feedback returned');
      }
      entry.vote = data.feedback.vote;
      entry.correctedText = data.feedback.correctedText || '';
    });
  }

  /** Re-render the control for this message wherever it's shown */
  function update(ctxKey, key) {
    const entry = contexts.get(ctxKey)?.get(key);
    for (const state of docs.values()) {
      const placed = state.ctxKey === ctxKey && state.placed.get(key);
      if (placed && entry) {
        render(placed.control, entry);
      }
    }
  }

  function render(control, entry) {
    const box = control.classList.contains(`${ROOT_CLASS}-box`) ? control : control.querySelector(`.${ROOT_CLASS}-box`);
    if (!box || !entry) {
      return;
    }
    const busy = !!(entry.saving || entry.suggestionSaving);
    box.setAttribute('aria-busy', busy ? 'true' : 'false');
    box.querySelectorAll('.aai-dw-vote').forEach((btn) => {
      const selected = entry.vote === btn.dataset.vote;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.classList.toggle('aai-dw-selected', selected);
      btn.classList.toggle('aai-dw-busy', entry.saving === btn.dataset.vote);
      btn.setAttribute('aria-disabled', busy ? 'true' : 'false');
    });

    const status = box.querySelector('.aai-dw-status');
    const retry = box.querySelector('.aai-dw-retry');
    status.classList.toggle('aai-dw-error', !!entry.error);
    if (entry.saving) {
      status.textContent = 'Saving…';
    } else if (entry.error) {
      status.textContent = 'Feedback wasn\'t saved.';
    } else if (entry.justSaved && entry.vote) {
      status.textContent = 'Saved';
    } else {
      status.textContent = '';
    }
    retry.hidden = !entry.error || !!entry.saving;

    const suggestBox = box.querySelector('.aai-dw-suggest');
    const showSuggest = entry.vote === 'down' && !!(entry.suggestionOpen || entry.suggestionError);
    suggestBox.hidden = !showSuggest;
    box.querySelector('.aai-dw-edit').hidden = !(entry.vote === 'down' && !showSuggest && !entry.saving);
    box.querySelector('.aai-dw-edit').textContent = entry.correctedText ? 'Edit suggestion' : 'Add suggestion';

    const text = box.querySelector('.aai-dw-text');
    const wantedText = entry.draft ?? entry.correctedText ?? '';
    if (showSuggest && text.value !== wantedText && text.ownerDocument.activeElement !== text) {
      text.value = wantedText;
    }
    text.readOnly = !!entry.suggestionSaving;
    box.querySelector('.aai-dw-save').setAttribute('aria-disabled', busy ? 'true' : 'false');
    const suggestStatus = box.querySelector('.aai-dw-suggest-status');
    suggestStatus.classList.toggle('aai-dw-error', !!entry.suggestionError);
    suggestStatus.textContent = entry.suggestionSaving ? 'Saving…'
      : entry.suggestionError ? 'Feedback wasn\'t saved.'
        : entry.suggestionSaved ? 'Suggestion saved' : '';
    box.querySelector('.aai-dw-suggest-retry').hidden = !entry.suggestionError || !!entry.suggestionSaving;
    if (entry.suggestionSaved && !showSuggest && !entry.saving && !entry.error) {
      status.textContent = 'Suggestion saved';
    }
  }

  /* ---------- styles (injected per frame: the extension's CSS only reaches the top page) ---------- */

  function ensureStyle(doc) {
    if (doc.getElementById(STYLE_ID)) {
      return;
    }
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${ROOT_CLASS}-box { all: initial; display: block; box-sizing: border-box; margin: 2px 0 8px;
        font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #475569; }
      .${ROOT_CLASS}-box * { box-sizing: border-box; font: inherit; }
      /* VinSolutions floats chat bubbles. Clear them so each rating sits below its own message. */
      .${ROOT_CLASS}-box.aai-dw-sms { clear: both; text-align: right; }
      .${ROOT_CLASS}-box .aai-dw-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
      .${ROOT_CLASS}-box.aai-dw-sms .aai-dw-row { justify-content: flex-end; }
      .${ROOT_CLASS}-box .aai-dw-label { margin-right: 2px; }
      .${ROOT_CLASS}-box button { cursor: pointer; border-radius: 6px; margin: 0; }
      .${ROOT_CLASS}-box .aai-dw-vote { display: inline-flex; align-items: center; justify-content: center;
        width: 26px; height: 24px; padding: 0; border: 1px solid #cbd5e1; background: #fff; color: #475569; }
      .${ROOT_CLASS}-box .aai-dw-vote:hover { background: #f1f5f9; }
      .${ROOT_CLASS}-box .aai-dw-vote.aai-dw-selected[data-vote="up"] { background: #dcfce7; border-color: #16a34a; color: #15803d; }
      .${ROOT_CLASS}-box .aai-dw-vote.aai-dw-selected[data-vote="down"] { background: #fee2e2; border-color: #dc2626; color: #b91c1c; }
      .${ROOT_CLASS}-box .aai-dw-vote.aai-dw-busy { opacity: .6; }
      .${ROOT_CLASS}-box button:focus-visible, .${ROOT_CLASS}-box textarea:focus-visible {
        outline: 2px solid #2563eb; outline-offset: 2px; }
      .${ROOT_CLASS}-box .aai-dw-link { border: 0; background: none; padding: 0 2px; color: #2563eb; text-decoration: underline; }
      .${ROOT_CLASS}-box .aai-dw-error { color: #b91c1c; }
      .${ROOT_CLASS}-box [hidden] { display: none !important; }
      .${ROOT_CLASS}-box .aai-dw-suggest { display: block; text-align: left; margin: 6px 0 0 auto; max-width: 420px; }
      .${ROOT_CLASS}-box .aai-dw-suggest-label { display: block; color: #334155; font-weight: 600; }
      .${ROOT_CLASS}-box .aai-dw-text { display: block; width: 100%; margin: 4px 0; padding: 6px; resize: vertical;
        border: 1px solid #cbd5e1; border-radius: 6px; font-weight: 400; color: #0f172a; background: #fff; }
      .${ROOT_CLASS}-box .aai-dw-save { padding: 3px 10px; border: 1px solid #2563eb; background: #2563eb; color: #fff; }
      .${ROOT_CLASS}-box [aria-disabled="true"] { cursor: default; }
    `;
    (doc.head || doc.documentElement).appendChild(style);
  }

  try {
    start();
  } catch (error) {
    console.warn('AAI CRM Extension: Dwight feedback is off', error);
  }
})();
