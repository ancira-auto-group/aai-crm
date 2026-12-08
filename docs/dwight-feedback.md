# Rate Dwight's messages inside VinSolutions

BDAs can rate one of Dwight's sent texts or emails where they read it in VinSolutions, with one click:
**Rate Dwight's reply 👍 👎**. A thumbs down then offers an optional **What should Dwight have said?** box.
Votes go to Dwight's backend, which shows them to managers in its **Responses** log.

This is **off by default**. Nobody sees anything until the AAI server is configured (below) *and* Dwight's
backend has the two operations described here. With it off, the extension behaves exactly as before.

## How it works

```
VinSolutions page ──ids only──▶ AAI extension ──AAI session──▶ AAI server ──server key + reviewer──▶ Dwight
```

1. In the texting frame and the Notes & History frame, the extension finds **candidate** messages, by markup only:
   - Text: `.sms__user[id]` (an outgoing bubble). Its numeric `id` is the VinSolutions message id.
   - Email: `.notes-and-history-item[data-unique-identifier-type="AutoLeadMessageID"][data-direction="Outbound"]`
     tagged `Email-Communication`, id from `data-unique-identifier-value`.
   - The dealer and customer ids come from the `dealerId` and `customerId` query parameters of the frame's URL
     or the frames around it. If they can't be found, the page is left alone.
2. It sends **only ids** (dealer, customer, channel, message id) to the AAI server, in batches of up to 50.
   Never message text, names, phone numbers, CRM cookies or credentials.
3. The AAI server checks the person is signed in and works at the store that dealer belongs to, then asks Dwight.
   Dwight answers with the messages that are its own **verified** sends for that customer (and in its pilot).
4. Only those messages get a control, placed right after the bubble or row (never inside it, and clicks on it
   don't reach the CRM). Changing customer, dealer or signed-in person removes every control, and late answers
   for the old context are ignored.
5. A vote is saved on the server first; the thumb shows as selected only after Dwight confirms.

The extension only reads VinSolutions. It never clicks, types or changes anything there.

## Setting it up (AAI server)

Set these on the AAI server (Vercel → Settings → Environment Variables), then redeploy:

| Variable | Example | Description |
|---|---|---|
| `DWIGHT_API_URL` | `https://dwight.ancira.app` | Dwight's backend. |
| `DWIGHT_API_KEY` | (secret) | A key Dwight's backend accepts for these two calls only. Never shipped in the extension. |
| `DWIGHT_FEEDBACK_DEALERS` | `12345=NIS` | Which VinSolutions dealer id belongs to which rooftop (AAI rooftop **name**). Comma-separate several. |

The feature turns on, within about 10 minutes (the next account refresh), for people with an active rooftop
listed in `DWIGHT_FEEDBACK_DEALERS`. Unset any of the three to turn it off for everyone.

## What Dwight's backend needs to add (release dependency)

Two `POST` routes, called **only by the AAI server**, with `Authorization: Bearer <DWIGHT_API_KEY>`.
Reject anything without that key. All ids are strings of digits. `reviewer` always comes from the AAI session
(the extension can't set it); `reviewer.email` and `reviewer.hubId` (the person's Ancira Auth id, when AAI
uses Ancira Auth) are the stable identity to record.

The AAI server has already checked that the person is signed in and works at the store that `dealerId`
belongs to. **Dwight must still enforce its own rules**: the pilot boundary (`lib/pilot-profiles.ts`), the
`state='verified'` check, and an exact match of dealer + customer + channel + native message id.

### `POST /api/staff-feedback/lookup`

```json
{
  "source": "aai-crm-extension",
  "reviewer": { "aaiUserId": 42, "hubId": "…uuid… or null", "email": "bda@ancira.com", "name": "Jane BDA" },
  "dealerId": "12345",
  "customerId": "67890",
  "items": [ { "channel": "sms", "messageId": "900001" }, { "channel": "email", "messageId": "900002" } ]
}
```

Answer `200` with only the eligible matches: a unique `outbound_responses` row with `state='verified'` for
exactly that dealer, customer, channel and native outbound id, for a pilot customer. Leave out everything else.

```json
{
  "matches": [
    { "channel": "sms", "messageId": "900001", "responseRef": "opaque-ref",
      "feedback": { "vote": "down", "correctedText": "…", "updatedAt": "2026-12-08T15:00:00Z" } }
  ]
}
```

- `responseRef`: an opaque reference to the response (letters, digits, `. _ : -`, at most 200 characters).
  Not a guessable sequential id on its own; it is always re-checked against the full message key.
- `feedback`: **this reviewer's** current vote on it, or `null`. Never other people's.

### `POST /api/staff-feedback`

```json
{
  "source": "aai-crm-extension",
  "reviewer": { "aaiUserId": 42, "hubId": "…", "email": "bda@ancira.com", "name": "Jane BDA" },
  "responseRef": "opaque-ref",
  "dealerId": "12345", "customerId": "67890", "channel": "sms", "messageId": "900001",
  "vote": "down",
  "correctedText": "What Dwight should have said, or null"
}
```

- Recheck the pilot boundary, `state='verified'`, and that `responseRef` is that exact message. If not: `404`.
- **Upsert** one current vote per reviewer per response. Every save carries the full state: a thumbs up has
  `correctedText: null` (clear it); a thumbs down keeps or sets it. Repeated clicks and retries resolve to one row.
- Answer `200` with the saved state: `{ "feedback": { "vote", "correctedText", "updatedAt" } }`.

### Where it goes in Dwight

Use the existing outbound feedback workflow (`outbound_feedback`): 👍 → `useful`, 👎 → `needs_changes`,
suggestion → `corrected_text` (2,000 characters; the AAI server enforces the same limit). Record the reviewer,
source `aai-crm-extension` and time. Keep dashboard feedback (including `incorrect`) and any practice case
linked to it as they are; if adding a uniqueness constraint for these votes, scope it to source
`aai-crm-extension`. Show the votes in the Responses log, where managers can already choose
**Remember this correction**. A vote alone must never message the customer or change prompts or training data.

The dashboard's own `/api/responses` POST keeps its same-origin, signed-in checks; these routes are separate
and accept only the AAI server's key.

## Trying it locally

`server/test/mock-dwight.mjs` is a stand-in for Dwight's two routes, with a few verified sends for dealer
`1001` (customer `2002`: text `900001`, email `900002`; text `900003` is pending; customer `2003`: text `900011`).

```bash
cd server
node test/mock-dwight.mjs &
DWIGHT_API_URL=http://127.0.0.1:4011 DWIGHT_API_KEY=test-dwight-key DWIGHT_FEEDBACK_DEALERS=1001=NIS npm run dev
```

The API tests (`npm test`, and CI) cover lookups, votes, a second reviewer, and refusals for no sign-in,
another store, bad input and mismatched message keys.

## Before the first live check

These come from Dwight's NIS manager-access pilot and haven't been seen in a BDA's own view yet. Confirm them
in the first acceptance check with one NIS BDA:

- [ ] The texting frame is same-origin with the page the extension runs on, and its URL has `dealerId` and `customerId`.
- [ ] The Notes & History frame (or a frame around it) has `dealerId` and `customerId` in its URL. If the
      customer id only appears elsewhere on the profile, `contextFor()` in `extension/dwight-feedback.js` needs
      updating to match how Dwight's email reader finds it.
- [ ] How the `Email-Communication` tag appears on a history row (the extension accepts it in an attribute,
      a class, or a tag label's text).
- [ ] With the enrolled test profiles only (Rob Malanowski and Krystin Bauer), Dwight's checking and sending
      paused: one text and one email get a control and save to the right response in Dwight's log; a
      human-written message gets none.
