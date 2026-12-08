// Stand-in for Dwight's backend (the two staff-feedback operations in docs/dwight-feedback.md), for tests
// and for trying the extension locally. Keeps everything in memory.
//
// Verified Dwight sends it knows (dealer 1001):
//   customer 2002: text 900001, email 900002 (verified); text 900003 (pending, never eligible)
//   customer 2003: text 900011 (verified)
// GET /__last returns the last request it received (path, headers, body); POST /__reset forgets all feedback.
import http from 'node:http';

const port = Number(process.env.MOCK_DWIGHT_PORT || 4011);
const KEY = process.env.DWIGHT_API_KEY || 'test-dwight-key';

const RESPONSES = [
  { ref: 'resp_sms_1', dealerId: '1001', customerId: '2002', channel: 'sms', messageId: '900001', state: 'verified' },
  { ref: 'resp_email_1', dealerId: '1001', customerId: '2002', channel: 'email', messageId: '900002', state: 'verified' },
  { ref: 'resp_sms_pending', dealerId: '1001', customerId: '2002', channel: 'sms', messageId: '900003', state: 'pending' },
  { ref: 'resp_sms_2', dealerId: '1001', customerId: '2003', channel: 'sms', messageId: '900011', state: 'verified' }
];
const feedback = new Map(); // `${ref}|${aaiUserId}` -> { vote, correctedText, updatedAt }
let last = null;

const find = (b) => RESPONSES.find((r) => r.state === 'verified' && r.dealerId === b.dealerId &&
  r.customerId === b.customerId && r.channel === b.channel && r.messageId === b.messageId);

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/__last') {
    return send(res, 200, last);
  }
  if (req.method === 'POST' && req.url === '/__reset') {
    feedback.clear();
    last = null;
    return send(res, 200, { ok: true });
  }
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    last = { path: req.url, authorization: req.headers.authorization || null, body };
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      return send(res, 401, { error: 'Unauthorized' });
    }
    const reviewer = body.reviewer?.aaiUserId;

    if (req.method === 'POST' && req.url === '/api/staff-feedback/lookup') {
      const matches = [];
      for (const item of body.items || []) {
        const r = find({ ...body, ...item });
        if (r) {
          matches.push({ channel: r.channel, messageId: r.messageId, responseRef: r.ref,
            feedback: feedback.get(`${r.ref}|${reviewer}`) || null });
        }
      }
      return send(res, 200, { matches });
    }

    if (req.method === 'POST' && req.url === '/api/staff-feedback') {
      const r = find(body);
      if (!r || r.ref !== body.responseRef || !reviewer) {
        return send(res, 404, { error: 'Not found' });
      }
      const saved = {
        vote: body.vote,
        correctedText: body.vote === 'down' ? body.correctedText || null : null,
        updatedAt: new Date().toISOString()
      };
      feedback.set(`${r.ref}|${reviewer}`, saved);
      return send(res, 200, { feedback: saved });
    }
    send(res, 404, { error: 'Not found' });
  });
}).listen(port, () => console.log(`mock Dwight on ${port}`));
