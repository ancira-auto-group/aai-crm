// Stand-in for the OpenAI Chat Completions streaming API, for tests.
// Replies "Mock reply from <model>." (or a fixed JSON answer when asked for JSON) and remembers the last request (GET /__last).
// Messages containing FAIL429 get a 429 error.
import http from 'node:http';

const port = Number(process.env.MOCK_OPENAI_PORT || 4010);
let last = null;

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/__last') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(last));
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', async () => {
    last = JSON.parse(body || '{}');
    const lastUser = last.messages?.filter((m) => m.role === 'user').at(-1)?.content || '';
    if (lastUser.includes('FAIL429')) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Rate limit' } }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // Vehicle features (asks for JSON): a fixed answer: out of order, with a duplicate, a name that isn't on the list and a needless Hot
    const system = last.messages?.[0]?.content || '';
    let reply = `Mock reply from ${last.model}.`;
    const asked = last.messages?.[1]?.content || '';
    if (system.includes('Reply with a JSON object only') && asked.includes('Trim words in the selection: XSE')) {
      // Drivetrain tests: the AI says All-Wheel Drive whatever the vehicle is
      reply = '{"trim": "XSE", "trimSource": "selection", "features": ["CarPlay", "All-Wheel Drive"], "note": ""}';
    } else if (system.includes('Reply with a JSON object only')) {
      // With installed options: one feature from an option, one "installed" name that isn't in the list, and a
      // package no installed option is named after. Without: a package the Edmunds page doesn't name
      reply = system.includes('# Installed options and packages')
        ? '{"trim": "LE", "trimSource": "page", "features": ["Tow Package", "CarPlay", "Package - Bed Utility Group"], "installed": ["tow package", "Sunroof", "Package - Bed Utility Group"], "note": ""}'
        : '{"trim": "LE", "trimSource": "page", "features": ["Backup Camera", "CarPlay", "Made Up Feature", "Adaptive Cruise", "carplay", "Hot", "Premium Package"], "note": ""}';
    }
    for (const word of reply.split(' ')) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `${word} ` } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 5));
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}).listen(port, () => console.log(`mock OpenAI on ${port}`));
