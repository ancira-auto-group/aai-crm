// Feedback on Dwight's sent messages, from inside VinSolutions (off unless configured).
//
// The extension never talks to Dwight directly. It sends message identifiers (dealer, customer, channel and
// VinSolutions message id: never message text) to this server with the person's normal AAI session. This
// server checks that the person works at the store that VinSolutions dealer belongs to, then calls Dwight's
// backend with this server's own key and the signed-in person's identity. Dwight decides which messages are
// its own verified sends (and pilot customers) and stores the votes. See docs/dwight-feedback.md.
//
//   DWIGHT_API_URL            Dwight's backend, e.g. https://dwight.ancira.app
//   DWIGHT_API_KEY            Secret shared with Dwight for these calls (server to server only)
//   DWIGHT_FEEDBACK_DEALERS   Which VinSolutions dealer ids belong to which rooftop (by rooftop name),
//                             e.g. "12345=NIS". Only people at those rooftops see the feature.
import { HttpError } from './http.js';

const TIMEOUT_MS = 8000;

/** The configuration, or null when the feature is off */
export function dwightConfig() {
  const url = (process.env.DWIGHT_API_URL || '').trim().replace(/\/+$/, '');
  const key = (process.env.DWIGHT_API_KEY || '').trim();
  const dealers = new Map(); // VinSolutions dealer id -> rooftop name (upper case)
  for (const pair of (process.env.DWIGHT_FEEDBACK_DEALERS || '').split(',')) {
    const [dealerId, rooftop] = pair.split('=').map((s) => (s || '').trim());
    if (/^\d{1,12}$/.test(dealerId) && rooftop) {
      dealers.set(dealerId, rooftop.toUpperCase());
    }
  }
  if (!url || !key || dealers.size === 0) {
    return null;
  }
  return { url, key, dealers };
}

const activeRooftopNames = (user) =>
  new Set((user.rooftops || []).filter((r) => r.active).map((r) => String(r.name).toUpperCase()));

/** Whether the extension should show the feature to this person at all */
export function dwightFeedbackEnabledFor(user, config = dwightConfig()) {
  if (!config) {
    return false;
  }
  const mine = activeRooftopNames(user);
  return [...config.dealers.values()].some((name) => mine.has(name));
}

/**
 * Check the feature is on and the person works at the store this VinSolutions dealer id belongs to.
 * Returns the configuration.
 */
export function requireDealerAccess(user, dealerId) {
  const config = dwightConfig();
  if (!config) {
    throw new HttpError(404, 'Dwight feedback is not turned on', 'dwight_off');
  }
  const rooftop = config.dealers.get(dealerId);
  if (!rooftop || !activeRooftopNames(user).has(rooftop)) {
    throw new HttpError(403, 'You can\'t rate messages for this store', 'dwight_forbidden');
  }
  return config;
}

/** Who is giving feedback, from the session only (never from the request body) */
export function reviewerFrom(user) {
  return { aaiUserId: user.id, hubId: user.hub_id || null, email: user.email, name: user.name || null };
}

/**
 * POST to Dwight's backend. Returns { status, data }; throws a 502 if Dwight can't be reached or fails.
 * Logs only the path and status, never the body.
 */
export async function callDwight(config, path, body) {
  let response;
  try {
    response = await fetch(`${config.url}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'aai-crm-extension', ...body }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    console.error(`Dwight ${path}: unreachable (${error.name})`);
    throw new HttpError(502, 'Dwight can\'t be reached right now', 'dwight_unavailable');
  }
  const data = await response.json().catch(() => null);
  if (response.status >= 500 || (!response.ok && response.status !== 404 && response.status !== 403)) {
    console.error(`Dwight ${path}: HTTP ${response.status}`);
    throw new HttpError(502, 'Dwight couldn\'t save that right now', 'dwight_unavailable');
  }
  return { status: response.status, data };
}

/* ---------- request validation ---------- */

const DIGITS = /^\d{1,20}$/;
export const CHANNELS = new Set(['sms', 'email']);
export const VOTES = new Set(['up', 'down']);
export const MAX_LOOKUP_ITEMS = 50;
export const MAX_CORRECTED_TEXT = 2000;
const RESPONSE_REF = /^[A-Za-z0-9._:-]{1,200}$/;

/** A VinSolutions id (dealer, customer or message) as a string of digits */
export function digitsId(value, field) {
  const s = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof s !== 'string' || !DIGITS.test(s)) {
    throw new HttpError(400, `Invalid ${field}`);
  }
  return s;
}

export function channelOf(value) {
  if (!CHANNELS.has(value)) {
    throw new HttpError(400, 'Invalid channel');
  }
  return value;
}

export function responseRefOf(value) {
  if (typeof value !== 'string' || !RESPONSE_REF.test(value)) {
    throw new HttpError(400, 'Invalid response reference');
  }
  return value;
}

/** Saved feedback as Dwight returned it, reduced to what the extension shows */
export function cleanFeedback(feedback) {
  if (!feedback || !VOTES.has(feedback.vote)) {
    return null;
  }
  const text = typeof feedback.correctedText === 'string' ? feedback.correctedText.slice(0, MAX_CORRECTED_TEXT) : '';
  return {
    vote: feedback.vote,
    correctedText: feedback.vote === 'down' && text ? text : null,
    updatedAt: typeof feedback.updatedAt === 'string' ? feedback.updatedAt : null
  };
}
