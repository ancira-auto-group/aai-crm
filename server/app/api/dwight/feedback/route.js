import { requireUser } from '../../../../lib/auth.js';
import {
  MAX_CORRECTED_TEXT, VOTES, callDwight, channelOf, cleanFeedback, digitsId, requireDealerAccess, responseRefOf,
  reviewerFrom
} from '../../../../lib/dwight.js';
import { HttpError, json, readJson, route } from '../../../../lib/http.js';

export const runtime = 'nodejs';

/**
 * POST /api/dwight/feedback { responseRef, dealerId, customerId, channel, messageId, vote: 'up'|'down', correctedText? }
 * Save this person's vote on one of Dwight's sent messages (one current vote per person per message).
 * correctedText ("What should Dwight have said?") only goes with a thumbs down; a thumbs up clears it.
 * → { feedback: { vote, correctedText, updatedAt } }
 */
export const POST = route(async (request) => {
  const user = await requireUser(request);
  const body = await readJson(request);
  const responseRef = responseRefOf(body.responseRef);
  const dealerId = digitsId(body.dealerId, 'dealer id');
  const customerId = digitsId(body.customerId, 'customer id');
  const channel = channelOf(body.channel);
  const messageId = digitsId(body.messageId, 'message id');
  if (!VOTES.has(body.vote)) {
    throw new HttpError(400, 'Invalid vote');
  }
  const vote = body.vote;
  const correctedText = vote === 'down' && typeof body.correctedText === 'string' ? body.correctedText.trim() : '';
  if (correctedText.length > MAX_CORRECTED_TEXT) {
    throw new HttpError(400, `The suggestion is too long (max ${MAX_CORRECTED_TEXT} characters)`);
  }
  const config = requireDealerAccess(user, dealerId);

  const { status, data } = await callDwight(config, '/api/staff-feedback', {
    reviewer: reviewerFrom(user),
    responseRef, dealerId, customerId, channel, messageId, vote,
    correctedText: correctedText || null
  });
  const feedback = status === 200 ? cleanFeedback(data?.feedback) : null;
  if (!feedback) {
    throw new HttpError(404, 'That message can\'t be rated', 'dwight_not_found');
  }
  return json({ feedback });
});
