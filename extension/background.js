/**
 * Background Service Worker for AAI CRM Extension
 * Signs users in to the AAI for CRM server and relays generation requests to it.
 * The OpenAI key, model choice, prompts and usage tracking all live on the server.
 */

importScripts('config.js', 'vehicle.js');

const GENERATE_PORT_NAME = 'aai-generate';
const REQUEST_TIMEOUT_MS = 15000; // Max wait for a response, and between streamed chunks
const EXTENSION_VERSION = chrome.runtime.getManifest().version;

// Storage keys from v2 (per-user OpenAI keys, local prompts and usage). Removed on upgrade.
const LEGACY_LOCAL_KEYS = [
  'openai_api_key', 'remember_api_key', 'model', 'usage_stats',
  'enhance_prompt', 'enhance_url', 'enhance_last_updated', 'enhance_fetch_error',
  'response_prompt', 'response_url', 'response_last_updated', 'response_fetch_error'
];
const LEGACY_ALARMS = ['dailyEnhancePromptRefresh', 'dailyResponsePromptRefresh'];

/**
 * Clean up v2 settings on install/update. Old API keys must not linger on disk.
 */
chrome.runtime.onInstalled.addListener((details) => {
  console.log('AAI CRM Extension: Installed/Updated', details.reason);
  chrome.storage.local.remove(LEGACY_LOCAL_KEYS);
  chrome.storage.session.remove(['openai_api_key']);
  LEGACY_ALARMS.forEach((name) => chrome.alarms?.clear(name));
});

/* ---------- account state ---------- */

async function getServerUrl() {
  const { server_url: url } = await chrome.storage.local.get(['server_url']);
  return (url || AAI_DEFAULT_SERVER_URL).replace(/\/+$/, '');
}

async function getAuth() {
  const { auth_token: token, account } = await chrome.storage.local.get(['auth_token', 'account']);
  return { token: token || null, account: account || null };
}

async function clearAuth() {
  await chrome.storage.local.remove(['auth_token', 'account', 'last_store_id']);
}

/**
 * Error from the server, with its machine-readable code (e.g. 'signed_out')
 */
class ServerError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Call the server. Adds the session token and extension version; throws ServerError on failure.
 * Returns the raw Response when stream: true, otherwise parsed JSON.
 */
async function callServer(path, { method = 'GET', body, signal, stream = false } = {}) {
  const { token } = await getAuth();
  const headers = { 'X-AAI-Extension-Version': EXTENSION_VERSION };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (body) {
    headers['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetch(`${await getServerUrl()}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      throw error;
    }
    throw new ServerError('Can\'t reach the AAI server. Check your internet connection and try again.');
  }

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const error = new ServerError(data.error || `Server error (${response.status})`, {
      status: response.status,
      code: data.code
    });
    if (error.code === 'signed_out' || error.code === 'disabled') {
      await clearAuth();
    }
    throw error;
  }

  return stream ? response : response.json();
}

async function signIn(email, password) {
  const data = await callServer('/api/auth/login', {
    method: 'POST',
    body: { email, password, client: 'extension' }
  });
  await chrome.storage.local.set({ auth_token: data.token, account: { user: data.user } });
  return getAccount();
}

async function signOut() {
  try {
    await callServer('/api/auth/logout', { method: 'POST' });
  } catch (error) {
    console.warn('AAI CRM Extension: Sign-out request failed; clearing local session anyway', error);
  }
  await clearAuth();
}

/**
 * Fetch the signed-in user, their model and this month's usage, and cache it
 */
async function getAccount() {
  const data = await callServer('/api/me');
  await chrome.storage.local.set({ account: { ...data, fetchedAt: Date.now() } });
  return data;
}

// Rooftop assignments change rarely; refresh the cached account in the background when it's older than this
const ACCOUNT_REFRESH_MS = 10 * 60 * 1000;

async function changePassword(currentPassword, newPassword) {
  await callServer('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } });
  return getAccount();
}

/**
 * Current keyboard shortcuts for the two actions (empty string if unassigned)
 */
async function getShortcuts() {
  const commands = await chrome.commands.getAll();
  const shortcutFor = (name) => commands.find(c => c.name === name)?.shortcut || '';
  return {
    enhance: shortcutFor('enhance-selection'),
    response: shortcutFor('reply-to-selection'),
    features: shortcutFor('vehicle-features')
  };
}

/**
 * Local status, no network: is someone signed in, and who (as of the last server check)
 */
async function getStatus() {
  const [{ token, account }, shortcuts, { last_store_id: lastStoreId }] = await Promise.all([
    getAuth(), getShortcuts(), chrome.storage.local.get(['last_store_id'])
  ]);
  if (token && Date.now() - (account?.fetchedAt || 0) > ACCOUNT_REFRESH_MS) {
    // Picks up rooftop changes made by an admin; the next modal sees them
    getAccount().catch(() => {});
  }
  return {
    signedIn: !!token,
    mustChangePassword: !!account?.user?.mustChangePassword,
    user: account?.user || null,
    lastStoreId: lastStoreId ?? null,
    features: account?.features || {},
    shortcuts
  };
}

/* ---------- messages ---------- */

/**
 * Keyboard shortcuts: ask the page's content script to act on the current selection
 */
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'vehicle-features' && tab?.id) {
    // Its own action name, so the VinSolutions content script ignores it
    chrome.tabs.sendMessage(tab.id, { action: 'featuresShortcut' }, { frameId: 0 }).catch(() => {});
    return;
  }
  const mode = { 'enhance-selection': 'enhance', 'reply-to-selection': 'response' }[command];
  if (!mode || !tab?.id) {
    return;
  }
  // Fails harmlessly on pages where the content script doesn't run
  chrome.tabs.sendMessage(tab.id, { action: 'shortcut', mode }, { frameId: 0 }).catch(() => {});
});

// The only actions content scripts (running inside CRM pages) may trigger
const CONTENT_SCRIPT_ACTIONS = new Set(['getStatus', 'openOptions', 'setLastStore', 'sendFeedback', 'sendOutcome', 'translate',
  'dwightLookup', 'dwightFeedback', 'edmundsTrims', 'vehicleFeatures']);

/* ---------- feedback on Dwight's messages (dwight-feedback.js) ---------- */

// Only identifiers ever leave the page: VinSolutions dealer, customer and message ids, as digit strings
const DWIGHT_ACTIONS = new Set(['dwightLookup', 'dwightFeedback']);
const VIN_HOSTS = /(^|\.)vinsolutions\.com$|(^|\.)vinsolutions\.app\.coxautoinc\.com$/i;
const digitsOrNull = (value) => (typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : null);

/** Dwight requests must come from the content script in the top frame of a VinSolutions page */
function isVinSolutionsPage(sender) {
  try {
    return sender.frameId === 0 && !!sender.tab && VIN_HOSTS.test(new URL(sender.url).hostname);
  } catch {
    return false;
  }
}

function dwightKeyFrom(request) {
  const key = { dealerId: digitsOrNull(request.dealerId), customerId: digitsOrNull(request.customerId) };
  if (!key.dealerId || !key.customerId) {
    throw new ServerError('Missing dealer or customer');
  }
  return key;
}

/* ---------- vehicle features on HomeNet IOL (homenet-features.js) ---------- */

const HOMENET_ACTIONS = new Set(['edmundsTrims', 'vehicleFeatures']);
const HOMENET_HOSTS = /(^|\.)homenetiol\.com$/i;
const EDMUNDS_TIMEOUT_MS = 15000;
const EDMUNDS_TAB_TIMEOUT_MS = 25000;
const EDMUNDS_TAB_READ_MS = 12000; // How long to keep reading a tab that hasn't shown the page yet
const EDMUNDS_TAB_POLL_MS = 700;
const EDMUNDS_MIN_TEXT_CHARS = 1500; // Less than this isn't a trims page (an error or "checking your browser" page)
const EDMUNDS_MAX_TEXT_CHARS = 60000; // Same limit as the server

function isHomenetPage(sender) {
  try {
    return !!sender.tab && HOMENET_HOSTS.test(new URL(sender.url).hostname);
  } catch {
    return false;
  }
}

/** Whether Edmunds answered with this model's own page, not a redirect to the make or the home page */
function isEdmundsModelPage(finalUrl, candidate, vehicle) {
  try {
    const path = new URL(finalUrl).pathname.toLowerCase();
    return path.startsWith(`/${vehicle.makeSlug}/${candidate.modelSlug}/${vehicle.year}/`);
  } catch {
    return false;
  }
}

/**
 * Plain request for an Edmunds page, with the person's Edmunds cookies like a normal visit.
 * Returns { status, url, text }. status 0 means it couldn't be read this way (blocked, timed out, offline).
 */
async function fetchEdmundsPage(url) {
  try {
    const response = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(EDMUNDS_TIMEOUT_MS) });
    if (response.status === 404 || response.status === 410) {
      return { status: 404, url: response.url, text: '' };
    }
    if (!response.ok) {
      return { status: 0, url, text: '' };
    }
    return { status: 200, url: response.url, text: aaiHtmlToText(await response.text()) };
  } catch {
    return { status: 0, url, text: '' };
  }
}

function waitForTabLoad(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      error ? reject(error) : resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        finish();
      }
    };
    const onRemoved = (id) => {
      if (id === tabId) {
        finish(new Error('Tab closed'));
      }
    };
    const timer = setTimeout(() => finish(new Error('Timed out')), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then((tab) => tab.status === 'complete' && finish()).catch(() => {});
  });
}

/**
 * Fallback when Edmunds refuses the plain request: read the page from a tab. One the person already has
 * open on that page is used as it is; otherwise a background tab is opened, read and closed again. Same { status, url, text } as fetchEdmundsPage.
 */
async function readEdmundsInTab(url) {
  let tab = null;
  let own = false; // Only a tab opened here is closed again
  try {
    // A tab the person already has on this page (they were asked to open it) is the surest read
    tab = (await chrome.tabs.query({ url: `${url}*` }).catch(() => []))[0] || null;
    if (!tab) {
      tab = await chrome.tabs.create({ url, active: false });
      own = true;
    }
    await waitForTabLoad(tab.id, EDMUNDS_TAB_TIMEOUT_MS).catch(() => {}); // A slow page may still be readable
    // The page fills in its lists after it loads, and a browser check reloads into the real page: keep
    // reading until there's a page worth of text, or time runs out
    const deadline = Date.now() + EDMUNDS_TAB_READ_MS;
    let read = null;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, EDMUNDS_TAB_POLL_MS));
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const main = document.querySelector('main')?.innerText || '';
            const body = document.body?.innerText || '';
            return {
              status: performance.getEntriesByType('navigation')[0]?.responseStatus || 200,
              url: location.href,
              text: main.length >= 1500 ? main : body,
              // What the page holds even if it isn't drawn (a tab in the background may not be)
              html: document.documentElement.outerHTML.slice(0, 3000000)
            };
          }
        });
        read = result;
      } catch {
        // The tab is between pages; try again
      }
      if (read) {
        read.text = String(read.text || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
        // The page's own content says more than what is drawn: trims' feature lists sit in sections that are
        // collapsed, or not drawn at all in a background tab. Use whichever is longer
        const fromHtml = aaiHtmlToText(read.html || '');
        if (fromHtml.length > read.text.length) {
          read.text = fromHtml;
        }
        if (read.status === 404 || read.status === 410 || read.text.length >= EDMUNDS_MIN_TEXT_CHARS) {
          break;
        }
      }
      if (Date.now() > deadline) {
        break;
      }
    }
    if (!read) {
      return { status: 0, url, text: '' };
    }
    if (read.status === 404 || read.status === 410) {
      return { status: 404, url: read.url, text: '' };
    }
    if (read.status >= 400 && read.text.length < EDMUNDS_MIN_TEXT_CHARS) {
      return { status: 0, url, text: '' };
    }
    return { status: 200, url: read.url, text: read.text };
  } catch (error) {
    console.warn('AAI CRM Extension: Could not read Edmunds in a tab', error);
    return { status: 0, url, text: '' };
  } finally {
    if (own && tab?.id) {
      chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

/* Which model names Edmunds has, learned from earlier lookups: { "2021|chevrolet|silverado-1500": time, ... },
   the time it was checked, negative when Edmunds had no such model. Forgotten after 30 days, in case a check
   was wrong. With it, a vehicle seen before needs one Edmunds request, or none when the server remembers
   the answer. */
const EDMUNDS_KNOWN_KEY = 'edmunds_models_v2'; // v2: 3.9.1 starts fresh, dropping names wrongly remembered as missing
const EDMUNDS_KNOWN_MAX = 600;
const EDMUNDS_KNOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** true (Edmunds has it), false (it doesn't) or undefined (not checked lately) */
function knownState(known, key) {
  const at = known[key];
  if (typeof at !== 'number' || Date.now() - Math.abs(at) > EDMUNDS_KNOWN_MS) {
    return undefined;
  }
  return at > 0;
}

const knownKey = (vehicle, candidate) => `${vehicle.year}|${vehicle.makeSlug}|${candidate.modelSlug}`;

async function loadKnownModels() {
  const { [EDMUNDS_KNOWN_KEY]: known } = await chrome.storage.local.get([EDMUNDS_KNOWN_KEY]);
  return known && typeof known === 'object' ? known : {};
}

async function saveKnownModels(found) {
  if (Object.keys(found).length === 0) {
    return;
  }
  const known = { ...(await loadKnownModels()), ...found };
  const keys = Object.keys(known);
  // Oldest first out
  keys.slice(0, Math.max(0, keys.length - EDMUNDS_KNOWN_MAX)).forEach((key) => delete known[key]);
  await chrome.storage.local.set({ [EDMUNDS_KNOWN_KEY]: known });
}

/**
 * The candidate Edmunds is known to have, when every longer model name is known not to exist
 * ("Atlas" only counts once "Atlas Cross Sport ..." has been ruled out). null when a request is needed.
 */
function knownCandidate(candidates, vehicle, known) {
  for (const candidate of candidates) {
    const state = knownState(known, knownKey(vehicle, candidate));
    if (state === true) {
      return candidate;
    }
    if (state !== false) {
      return null;
    }
  }
  return null;
}

/**
 * Find the Edmunds trims page for a vehicle and read it.
 * request.vehicle is aaiParseVehicle's result: { year, make, makeSlug, words } where words are the model
 * followed by the trim. Every model name it could be ("Silverado 1500 LT", "Silverado 1500", "Silverado") is
 * requested at once and the longest one Edmunds has wins.
 * request.knownOnly: answer from earlier lookups without any request, as { found: true, url, model, trim,
 * text: null }, or { found: false, unknown: true }.
 * Returns { found: true, url, model, trim, text } or { found: false, blocked, makeUrl, triedUrl }.
 */
async function findEdmundsTrims(request) {
  const v = request.vehicle || {};
  const vehicle = {
    year: Number(v.year),
    makeSlug: aaiSlug(v.makeSlug),
    words: (Array.isArray(v.words) ? v.words : []).slice(0, 12).map((w) => String(w).slice(0, 40))
  };
  if (!Number.isInteger(vehicle.year) || vehicle.year < 1980 || vehicle.year > 2049 || !vehicle.makeSlug || !vehicle.words.length) {
    throw new ServerError('Select the year, make and model first');
  }

  const allCandidates = aaiModelCandidates(vehicle);
  const known = await loadKnownModels();
  const sure = knownCandidate(allCandidates, vehicle, known);
  if (request.knownOnly) {
    return sure
      ? { found: true, url: sure.url, model: sure.model, trim: sure.trim, text: null }
      : { found: false, unknown: true };
  }

  // Skip names already known not to exist; when the model is known, that's the only request
  const candidates = sure ? [sure] : allCandidates.filter((c) => knownState(known, knownKey(vehicle, c)) !== false);
  const fetched = await Promise.all(candidates.map((candidate) => fetchEdmundsPage(candidate.url)));

  const learned = {};
  let useTab = false;
  let blocked = false;
  let result = null;
  for (const [index, candidate] of candidates.entries()) {
    let page = useTab ? { status: 0 } : fetched[index];
    const nearlyEmpty = (p) => p.status === 200 && p.text.length < EDMUNDS_MIN_TEXT_CHARS;
    if (page.status === 0 || nearlyEmpty(page)) {
      // Refused, or a nearly empty page (often "checking your browser", at any address): read it the way a
      // person would, in a tab
      useTab = true;
      page = await readEdmundsInTab(candidate.url);
    }
    if (page.status === 0 || nearlyEmpty(page)) {
      // Still nothing readable. That's Edmunds refusing, not proof that the model doesn't exist
      blocked = true;
      break;
    }
    if (page.status === 200 && isEdmundsModelPage(page.url, candidate, vehicle) && page.text.length >= EDMUNDS_MIN_TEXT_CHARS) {
      learned[knownKey(vehicle, candidate)] = Date.now();
      result = {
        found: true,
        url: candidate.url,
        model: candidate.model,
        trim: candidate.trim,
        text: page.text.slice(0, EDMUNDS_MAX_TEXT_CHARS)
      };
      break;
    }
    learned[knownKey(vehicle, candidate)] = -Date.now();
  }
  if (!result) {
    // Names Edmunds doesn't have are only worth remembering next to the one it does have. With nothing
    // found, remember nothing, so a bad answer from Edmunds can't stick; and forget what was remembered
    // if it no longer holds, so the next lookup checks every name again
    Object.keys(learned).forEach((key) => delete learned[key]);
    if (sure && !blocked) {
      allCandidates.forEach((c) => { learned[knownKey(vehicle, c)] = 0; });
    }
  }
  await saveKnownModels(learned).catch(() => {});

  return result || {
    found: false,
    blocked,
    makeUrl: `https://www.edmunds.com/${vehicle.makeSlug}/`,
    // The most likely page, for the person to open themselves
    triedUrl: allCandidates[allCandidates.length - 1]?.url || null
  };
}

const HANDLERS = {
  edmundsTrims: (request) => findEdmundsTrims(request),
  // Key features for the vehicle, picked by the AI from the Edmunds page with the admins' feature list
  vehicleFeatures: (request) => callServer('/api/features', {
    method: 'POST',
    body: {
      vehicle: {
        year: Number(request.vehicle?.year),
        make: String(request.vehicle?.make || '').slice(0, 60),
        model: String(request.vehicle?.model || '').slice(0, 80),
        trim: String(request.vehicle?.trim || '').slice(0, 120)
      },
      // Never empty: the server needs it, and the vehicle says the same thing
      selection: String(request.selection || [request.vehicle?.year, request.vehicle?.make, request.vehicle?.model, request.vehicle?.trim]
        .filter(Boolean).join(' ')).slice(0, 300),
      pageText: String(request.pageText || '').slice(0, 12000),
      installedOptions: (Array.isArray(request.installedOptions) ? request.installedOptions : [])
        .slice(0, 60).map((option) => String(option).slice(0, 300)),
      edmundsUrl: String(request.edmundsUrl || ''),
      edmundsText: String(request.edmundsText || '').slice(0, EDMUNDS_MAX_TEXT_CHARS),
      cacheOnly: request.cacheOnly === true,
      rooftopId: Number.isInteger(request.rooftopId) ? request.rooftopId : null
    },
    signal: AbortSignal.timeout(60000)
  }),
  // What happened to a result (used / discarded / edited) and its thumbs rating; best effort
  sendOutcome: (request) => callServer('/api/outcome', {
    method: 'POST',
    body: {
      requestId: String(request.requestId || ''),
      outcome: request.outcome,
      edited: request.edited,
      rating: request.rating
    }
  }),
  sendFeedback: (request) => callServer('/api/feedback', {
    method: 'POST',
    body: {
      message: String(request.message || '').slice(0, 2000),
      mode: request.mode,
      rooftopId: Number.isInteger(request.rooftopId) ? request.rooftopId : null,
      originalText: String(request.originalText || '').slice(0, 8000),
      aiText: String(request.aiText || '').slice(0, 8000)
    }
  }),
  // English preview of a Spanish (or other non-English) text; the content script has already redacted PII
  translate: (request) => callServer('/api/translate', {
    method: 'POST',
    body: {
      text: String(request.text || '').slice(0, 4000),
      rooftopId: Number.isInteger(request.rooftopId) ? request.rooftopId : null
    },
    signal: AbortSignal.timeout(30000)
  }),
  // Which of these sent messages are Dwight's, with this person's feedback on them
  dwightLookup: (request) => callServer('/api/dwight/lookup', {
    method: 'POST',
    body: {
      ...dwightKeyFrom(request),
      items: (Array.isArray(request.items) ? request.items : []).slice(0, 50)
        .map((item) => ({ channel: item?.channel === 'email' ? 'email' : 'sms', messageId: digitsOrNull(item?.messageId) }))
        .filter((item) => item.messageId)
    }
  }),
  dwightFeedback: (request) => callServer('/api/dwight/feedback', {
    method: 'POST',
    body: {
      ...dwightKeyFrom(request),
      responseRef: String(request.responseRef || '').slice(0, 200),
      channel: request.channel === 'email' ? 'email' : 'sms',
      messageId: digitsOrNull(request.messageId),
      vote: request.vote === 'down' ? 'down' : 'up',
      correctedText: request.vote === 'down' ? String(request.correctedText || '').slice(0, 2000) : null
    }
  }),
  getStatus: () => getStatus(),
  getAccount: () => getAccount(),
  signIn: (request) => signIn(request.email, request.password),
  signOut: () => signOut(),
  changePassword: (request) => changePassword(request.currentPassword, request.newPassword),
  openOptions: () => chrome.runtime.openOptionsPage(),
  // A multi-store user's Current store, shared by the popup, settings page and Enhance/Reply window
  setLastStore: (request) => chrome.storage.local.set({
    last_store_id: Number.isInteger(request.rooftopId) ? request.rooftopId : null
  }),
  getServerUrl: () => getServerUrl(),
  setServerUrl: async (request) => {
    // Changing servers ends the current session
    await signOut();
    if (request.url) {
      await chrome.storage.local.set({ server_url: request.url });
    } else {
      await chrome.storage.local.remove(['server_url']);
    }
    return getServerUrl();
  }
};

/**
 * One-shot messages from the content script, popup and options page.
 * Replies with { ok: true, data } or { ok: false, error, code }.
 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const handler = HANDLERS[request.action];
  if (!handler) {
    return false;
  }
  // Only the extension's own pages may sign in/out or change settings; content scripts can read status
  const fromContentScript = !!sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''));
  if (fromContentScript && !CONTENT_SCRIPT_ACTIONS.has(request.action)) {
    sendResponse({ ok: false, error: 'Not allowed' });
    return false;
  }
  if (HOMENET_ACTIONS.has(request.action) && !isHomenetPage(sender)) {
    sendResponse({ ok: false, error: 'Not allowed' });
    return false;
  }
  if (DWIGHT_ACTIONS.has(request.action) && !isVinSolutionsPage(sender)) {
    sendResponse({ ok: false, error: 'Not allowed' });
    return false;
  }

  Promise.resolve(handler(request))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({ ok: false, error: error.message, code: error.code }));
  return true;
});

/* ---------- streaming generation ---------- */

/**
 * Handle streaming generation requests from the content script.
 * Protocol (port messages to the content script):
 *   { type: 'delta', text }  - next chunk of generated text
 *   { type: 'done', text }   - generation finished
 *   { type: 'error', error, code } - generation failed
 * Disconnecting the port (e.g. closing the modal) cancels the request.
 * One request per port.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== GENERATE_PORT_NAME) {
    return;
  }

  const controller = new AbortController();
  let disconnected = false;

  port.onDisconnect.addListener(() => {
    disconnected = true;
    controller.abort();
  });

  const post = (message) => {
    if (!disconnected) {
      port.postMessage(message);
    }
  };

  port.onMessage.addListener(async (request) => {
    try {
      const { text, requestId } = await streamGeneration(request, controller, (delta) => post({ type: 'delta', text: delta }));
      post({ type: 'done', text, requestId });
    } catch (error) {
      if (disconnected) {
        return; // Cancelled by the user, nobody to report to
      }
      console.error('AAI CRM Extension: Error generating text', error);
      post({ type: 'error', error: friendlyError(error), code: error.code });
    }
    // The content script disconnects once it has received 'done' or 'error'
  });
});

function friendlyError(error) {
  if (error.code === 'signed_out') {
    return 'You\'re signed out. Open the extension settings to sign in';
  }
  if (error.code === 'password_change_required') {
    return 'Please set a new password in the extension settings first';
  }
  return error.message.replace(/\.$/, '');
}

/**
 * POST /api/generate and relay its server-sent events. Resolves with the final text.
 */
async function streamGeneration(request, controller, onDelta) {
  const { token } = await getAuth();
  if (!token) {
    throw new ServerError('Not signed in', { code: 'signed_out' });
  }

  let timedOut = false;
  let timeoutId = null;
  const resetTimeout = () => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
  };

  try {
    resetTimeout();
    const response = await callServer('/api/generate', {
      method: 'POST',
      body: {
        mode: request.mode,
        text: request.text,
        additionalContext: request.additionalContext || '',
        rooftopId: Number.isInteger(request.rooftopId) ? request.rooftopId : null,
        variant: typeof request.variant === 'string' ? request.variant.slice(0, 40) : '',
        conversation: Array.isArray(request.conversation) ? request.conversation.slice(-12) : []
      },
      signal: controller.signal,
      stream: true
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      resetTimeout();
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop(); // Keep any partial event for the next chunk

      for (const event of events) {
        const line = event.split('\n').find((l) => l.startsWith('data:'));
        if (!line) {
          continue;
        }
        const message = JSON.parse(line.slice(5));
        if (message.type === 'delta') {
          onDelta(message.text);
        } else if (message.type === 'done') {
          if (message.truncated) {
            console.warn('AAI CRM Extension: Response hit the length limit and may be cut off');
          }
          return { text: message.text, requestId: message.requestId || null };
        } else if (message.type === 'error') {
          throw new ServerError(message.error, { code: message.code });
        }
      }
    }

    throw new ServerError('The connection to the AAI server ended unexpectedly. Please try again.');

  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      throw new ServerError(timedOut ? 'Request timed out. Please try again.' : 'Request cancelled.');
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

console.log('AAI CRM Extension: Background service worker initialized');
