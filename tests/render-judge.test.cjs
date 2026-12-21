const { test, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stlhub-judge-"));
process.env.STORAGE_ROOT = directory;
const { db } = require("../.test-build/lib/db");
const queries = require("../.test-build/lib/queries");
const { thumbnailPath } = require("../.test-build/lib/storage");
const { judgeAgainstRequest, ollamaConfig, routeMeshChat } = require("../.test-build/lib/llm");
const { systemPromptFor } = require("../.test-build/lib/designPrompt");
const { reviewGeneration } = require("../.test-build/lib/enrich");

const seen = { description: "A box with a pitched roof.", shapes: ["box"], openings: [], visible_features: ["roof"] };
const brief = "private birdhouse with a circular front opening";
const verdict = { matches: false, confidence: "high", observations: "No visible hole.", problems: ["Missing entrance"] };
const valid = JSON.stringify(verdict);
const completion = (content, finish_reason = "stop") => Response.json({
  choices: [{ message: { content, reasoning: "private reasoning" }, finish_reason }],
  usage: { completion_tokens: 12 },
});
const originalFetch = global.fetch;
const originalWarn = console.warn;
let warnings;
beforeEach(() => {
  warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  global.fetch = async () => { throw new Error("Unexpected request"); };
});
afterEach(() => {
  global.fetch = originalFetch;
  console.warn = originalWarn;
});
after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });

test("render judge retries malformed or empty success once on the same route and deadline", async () => {
  for (const invalid of [
    completion("  ", "length"), completion(valid, "length"), completion(null),
    new Response("private invalid JSON"), completion("invalid private verdict"), Response.json({}),
  ]) {
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body), signal: options.signal });
      return calls.length === 1 ? invalid : completion(valid);
    };
    assert.deepEqual(await judgeAgainstRequest(brief, seen), verdict);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].signal, calls[1].signal);
    for (const call of calls) {
      assert.equal(call.url, ollamaConfig().baseUrl + "/chat/completions");
      assert.equal(call.body.model, ollamaConfig().model);
      assert.equal(call.body.temperature, 0);
      assert.equal(call.body.response_format, undefined);
    }
  }
  assert.equal(warnings.length, 6);
  assert.match(warnings[0], /finish=length, completion_tokens=12/);
  assert.doesNotMatch(warnings.join(" "), /private/);
});

test("strict verdicts reject string booleans, missing fields and contradictory evidence", async () => {
  for (const change of [
    { matches: "false" }, { matches: "true", problems: [] }, { matches: undefined }, { matches: 0 },
    { observations: " " }, { confidence: "maybe" }, { problems: [3] }, { problems: [""] },
    { problems: [] }, { matches: true }, { problems: undefined },
  ]) {
    let attempts = 0;
    global.fetch = async () => {
      attempts++;
      return completion(JSON.stringify({ ...verdict, ...change }));
    };
    await assert.rejects(judgeAgainstRequest(brief, seen), /Invalid render verdict/);
    assert.equal(attempts, 2);
  }
});

test("valid decisions never retry and incomplete visual reports never reach the judge", async () => {
  let attempts = 0;
  global.fetch = async () => {
    attempts++;
    return completion(attempts === 1 ? valid : JSON.stringify({ ...verdict, matches: true, observations: "Opening visible.", problems: [] }));
  };
  assert.equal((await judgeAgainstRequest(brief, seen)).matches, false);
  assert.equal((await judgeAgainstRequest(brief, seen)).matches, true);
  for (const change of [{ description: " " }, { openings: undefined }, { shapes: [null] }, { visible_features: {} }]) {
    await assert.rejects(judgeAgainstRequest(brief, { ...seen, ...change }), /Incomplete visual description/);
  }
  assert.equal(attempts, 2);
});

test("transport, timeout and HTTP errors do not retry or expose provider text", async () => {
  for (const fail of [
    () => { throw new DOMException("private timeout", "TimeoutError"); },
    () => { throw new Error("private upstream"); },
    () => new Response("private credential", { status: 503 }),
  ]) {
    let attempts = 0;
    global.fetch = async () => { attempts++; return fail(); };
    await assert.rejects(judgeAgainstRequest(brief, seen), err => !err.message.includes("private"));
    assert.equal(attempts, 1);
  }
});

test("a failed judge leaves the saved verdict intact without repeating vision", async () => {
  const project = queries.createProject("owner@example.invalid", "Birdhouse");
  const generation = queries.addGeneration(project.id, "", true, true, null);
  fs.writeFileSync(thumbnailPath(generation.id), "render");
  queries.setGenerationReview(generation.id, false, valid, "original");
  let descriptions = 0, judgments = 0;
  global.fetch = async url => {
    if (url.endsWith("/api/chat")) {
      descriptions++;
      return Response.json({ message: { content: JSON.stringify(seen) } });
    }
    judgments++;
    return completion("private malformed answer");
  };
  await reviewGeneration(generation.id, brief);
  assert.equal(descriptions, 1);
  assert.equal(judgments, 2);
  const current = queries.getGeneration(generation.id);
  assert.equal(current.review_json, valid);
  assert.equal(current.review_matches, 0);
  assert.equal(current.vlm_endpoint, "original");
  assert.doesNotMatch(warnings.join(" "), /private/);
});

test("router and discussion prompts direct scale changes to explicit resize controls", async () => {
  let prompt;
  global.fetch = async (_, options) => {
    prompt = JSON.parse(options.body).messages[0].content;
    return completion('{"route":"discussion"}');
  };
  assert.equal(await routeMeshChat("Make it bigger", []), "discussion");
  assert.match(prompt, /Size changes.*\nand rotation always use \{"route":"discussion"\}/);
  assert.match(systemPromptFor({ meshInfo: "{}" }), /Resize.*Preview change.*holes, clearances and walls/);
});

test("chat describes the manual choices before a fill or rotation preview", () => {
  const prompt = systemPromptFor({ meshInfo: "{}" });
  assert.match(prompt, /Rotate.*axis.*angle.*before.*Preview change/);
  assert.match(prompt, /Fill sealed spaces only.*outside.*every enclosed space/);
  assert.match(prompt, /Rebuild and fill.*gaps/);
  assert.doesNotMatch(prompt, /choose an axis.*in the preview/);
});
