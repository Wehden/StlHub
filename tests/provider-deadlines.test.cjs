const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

test('Qwen and direct OpenAI deadlines cover stalled response bodies, allowing the queue to advance', async () => {
  const server = http.createServer((request, response) => {
    request.resume();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.flushHeaders();
    // A reachable provider sends headers but never finishes its response.
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.OLLAMA_BASE_URL = base;
  process.env.OPENAI_BASE_URL = base;
  process.env.OLLAMA_TIMEOUT_MS = '100';
  process.env.OPENAI_TIMEOUT_MS = '100';
  process.env.OPENAI_API_KEY = 'test-only';
  try {
    const llm = require('../.test-build/lib/llm');
    const openai = require('../.test-build/lib/openai');
    for (const generate of [llm.generateDesignWithQwen, openai.generateDesignWithOpenAI]) {
      const started = Date.now();
      await assert.rejects(generate([], 'Describe a cube', {}), /abort|timed out/i);
      assert.ok(Date.now() - started < 2000);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
