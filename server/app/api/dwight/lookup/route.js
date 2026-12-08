import { requireUser } from '../../../../lib/auth.js';
import {
  MAX_LOOKUP_ITEMS, callDwight, channelOf, cleanFeedback, digitsId, requireDealerAccess, reviewerFrom
} from '../../../../lib/dwight.js';
import { HttpError, json, readJson, route } from '../../../../lib/http.js';

export const runtime = 'nodejs';

/**
 * POST /api/dwight/lookup { dealerId, customerId, items: [{ channel: 'sms'|'email', messageId }] }
 * Which of these VinSolutions messages are Dwight's verified sends, with this person's saved feedback.
 * Only identifiers are sent; Dwight omits anything it didn't send (or that isn't in its pilot).
 * → { matches: [{ channel, messageId, responseRef, feedback: { vote, correctedText, updatedAt } | null }] }
 */
export const POST = route(async (request) => {
  const user = await requireUser(request);
  const body = await readJson(request);
  const dealerId = digitsId(body.dealerId, 'dealer id');
  const customerId = digitsId(body.customerId, 'customer id');
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_LOOKUP_ITEMS) {
    throw new HttpError(400, `Send 1 to ${MAX_LOOKUP_ITEMS} messages`);
  }
  const seen = new Set();
  const items = [];
  for (const item of body.items) {
    const key = { channel: channelOf(item?.channel), messageId: digitsId(item?.messageId, 'message id') };
    const id = `${key.channel}:${key.messageId}`;
    if (!seen.has(id)) {
      seen.add(id);
      items.push(key);
    }
  }
  const config = requireDealerAccess(user, dealerId);

  const { status, data } = await callDwight(config, '/api/staff-feedback/lookup', {
    reviewer: reviewerFrom(user), dealerId, customerId, items
  });
  if (status !== 200) {
    return json({ matches: [] });
  }

  // Keep only well-formed answers to what was asked, once each
  const matches = [];
  for (const m of Array.isArray(data?.matches) ? data.matches : []) {
    const id = `${m?.channel}:${m?.messageId}`;
    if (seen.has(id) && typeof m.responseRef === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(m.responseRef)) {
      seen.delete(id);
      matches.push({ channel: m.channel, messageId: m.messageId, responseRef: m.responseRef, feedback: cleanFeedback(m.feedback) });
    }
  }
  return json({ matches });
});
