import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { ELEMENT_IDS, keepGoodQuestions, newWords, parseModelJson, questionProblem, readCoachInput, verifyElements } from "../coach.mjs";
import { createApp } from "../server.mjs";
import { fileURLToPath } from "node:url";

const LOGLINE = "무대 공포증으로 쫓겨난 배우가 폐관을 앞둔 극장에서 옛 라이벌과 마지막 오디션에 도전한다.";
const PAGE = process.env.CHECKLIST_HTML ?? fileURLToPath(new URL("../checklist.html", import.meta.url));

test("questions that write for the student are refused", () => {
  assert.equal(questionProblem("주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?", LOGLINE), null);
  assert.equal(questionProblem("옛 라이벌은 주인공의 무엇을 가장 흔들어 놓나요?", LOGLINE), null);
  assert.equal(questionProblem("\"옛 라이벌\"은 왜 마지막 오디션에 나왔나요?", LOGLINE), null);
  assert.equal(questionProblem("예를 들어 주인공에게 아픈 동생이 있다면 어떨까요?", LOGLINE), "suggestion");
  assert.equal(questionProblem("로그라인에 실패의 대가를 추가하면 좋지 않을까요?", LOGLINE), "suggestion");
  assert.equal(questionProblem("라이벌은 친구인가요, 원수인가요?", LOGLINE), "offers-choices");
  assert.equal(questionProblem("주인공이 극장을 지키려는 건가요 아니면 복수하려는 건가요?", LOGLINE), "offers-choices");
  assert.equal(questionProblem("\"아버지의 빚\"이 주인공을 어떻게 몰아붙이나요?", LOGLINE), "new-quoted-text");
  assert.equal(questionProblem("좋은 로그라인이에요. 주인공은 왜 무대가 두렵나요?", LOGLINE), "more-than-a-question");
  assert.equal(questionProblem("주인공은 무엇을 원하나요", LOGLINE), "not-one-question");
  assert.equal(questionProblem("What does the hero want?", LOGLINE), "not-korean");
  assert.equal(questionProblem("가".repeat(101) + "?", LOGLINE), "length");
});

test("an element counts as found only when its quote is really in the logline", () => {
  const elements = verifyElements({ action: "마지막 오디션에 도전한다", character: "무대 공포증으로 쫓겨난 배우", purpose: "극장을 구하기 위해", stakes: "" }, LOGLINE, ["stakes"]);
  assert.deepEqual(elements.action, { status: "found", quote: "마지막 오디션에 도전한다" });
  assert.equal(elements.character.status, "found");
  assert.equal(elements.purpose.status, "unclear");
  assert.equal(elements.stakes.status, "undecided");
  assert.equal(elements.outcome.status, "missing");
  assert.deepEqual(Object.keys(elements), ELEMENT_IDS);
});

test("only the logline and element lists are accepted", () => {
  assert.deepEqual(readCoachInput({ logline: `  ${LOGLINE}  `, selfCheck: ["action", "action"], writerName: "홍길동", studentNumber: "20261234" }),
    { logline: LOGLINE, selfCheck: ["action"], undecided: [] });
  assert.equal(readCoachInput({ logline: "짧음" }), null);
  assert.equal(readCoachInput({ logline: "가".repeat(501) }), null);
  assert.equal(readCoachInput({ logline: LOGLINE, selfCheck: ["score"] }), null);
  assert.equal(readCoachInput([LOGLINE]), null);
});

test("model JSON is found after reasoning text, code fences and trailing commas", () => {
  const reply = '{"found":{},"questions":[]}';
  assert.deepEqual(parseModelJson(`<think>{"draft":1}</think>\n\`\`\`json\n{"found":{"action":"a",},"questions":[{"element":"action","question":"q?"},],}\n\`\`\``),
    { found: { action: "a" }, questions: [{ element: "action", question: "q?" }] });
  assert.deepEqual(parseModelJson(`We think {"x":1}. Final: ${reply}`), { found: {}, questions: [] });
  assert.equal(parseModelJson("no json"), null);
  assert.equal(parseModelJson('{"found":"x","questions":[]}'), null);
});

test("good questions are kept, bad ones dropped, three at most", () => {
  const kept = keepGoodQuestions([
    { element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" },
    { element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" },
    { element: "unknown", question: "주인공은 왜 무대가 두렵나요?" },
    { element: "relationship", question: "예를 들어 라이벌이 형이라면 어떨까요?" },
    { element: "relationship", question: "옛 라이벌은 주인공의 무엇을 가장 흔들어 놓나요?" },
    { element: "outcome", question: "오디션이 끝날 때 주인공에게서 달라진 것은 무엇인가요?" },
    { element: "setting", question: "폐관을 앞둔 극장은 주인공의 선택을 어떻게 어렵게 만드나요?" },
  ], LOGLINE);
  assert.deepEqual(kept.map(item => item.element), ["stakes", "relationship", "outcome"]);
});

test("the page and the server use the same eight elements", { skip: !existsSync(PAGE) && "page not found" }, () => {
  const html = readFileSync(PAGE, "utf8");
  const ids = [...html.slice(html.indexOf("const COACH_ELEMENTS"), html.indexOf("const COACH_IDS")).matchAll(/\{id:'([a-z]+)'/g)].map(match => match[1]);
  assert.deepEqual(ids, ELEMENT_IDS);
});

// --- server with a fake AI ---
async function listen(server) {
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${server.address().port}`;
}
async function withServers(replies, run, overrides = {}) {
  const seen = [];
  const fake = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    seen.push(JSON.parse(body));
    const next = replies.shift() ?? { status: 500 };
    if (next.delay) await new Promise(done => setTimeout(done, next.delay));
    response.writeHead(next.status ?? 200, { "content-type": "application/json" });
    response.end(JSON.stringify(next.body ?? {}));
  });
  const fakeUrl = await listen(fake);
  const app = createApp({ page: PAGE, config: { baseUrl: fakeUrl, apiKey: "test-key", model: "ax-local", timeoutMs: 5000, perMinute: 120, concurrent: 4, waiting: 60, ...overrides } });
  const url = await listen(app);
  const warnings = [];
  const warn = console.warn;
  console.warn = message => warnings.push(String(message));
  try { await run(url, seen, warnings); } finally {
    console.warn = warn;
    app.close(); fake.close();
  }
}
const post = (url, body) => fetch(`${url}/api/coach`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const modelSays = value => ({ body: { model: "ax-local", choices: [{ message: { content: typeof value === "string" ? value : JSON.stringify(value) } }] } });

test("coach returns checked elements and only acceptable AI questions", async () => {
  const reply = { found: { action: "마지막 오디션에 도전한다", purpose: "극장을 구하려고" }, questions: [
    { element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" },
    { element: "purpose", question: "예를 들어 극장을 구하려는 거라면 어떨까요?" },
    { element: "relationship", question: "옛 라이벌은 주인공의 무엇을 가장 흔들어 놓나요?" },
  ] };
  await withServers([modelSays(reply)], async (url, seen) => {
    const response = await post(url, { logline: LOGLINE, selfCheck: ["action"], writerName: "홍길동", studentNumber: "20261234" });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.model, "ax-local");
    assert.equal(data.elements.action.status, "found");
    assert.equal(data.elements.purpose.status, "unclear");
    assert.deepEqual(data.questions.map(item => item.element), ["stakes", "relationship"]);
    const sent = JSON.stringify(seen[0]);
    assert.ok(!sent.includes("홍길동") && !sent.includes("20261234"), "name and student number are never sent to the AI");
    assert.equal(seen[0].response_format.type, "json_object");
  });
});

const CLAUDE = { provider: "claude", label: "Claude", model: "claude-opus-5-5", effort: "medium" };
const claudeSays = (value, stop = "end_turn") => ({ body: {
  id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5",
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
} });

test("Claude path: structured reply, rules still applied, no personal data sent", async () => {
  const reply = { found: Object.fromEntries(ELEMENT_IDS.map(id => [id, ""])), questions: [
    { element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" },
    { element: "purpose", question: "예를 들어 극장을 구하려는 거라면 어떨까요?" },
    { element: "relationship", question: "옛 라이벌은 주인공의 무엇을 가장 흔들어 놓나요?" },
  ] };
  reply.found.action = "마지막 오디션에 도전한다";
  await withServers([claudeSays(reply)], async (url, seen) => {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.deepEqual(health, { ok: true, ai: true, model: "Claude", codeRequired: false });
    const response = await post(url, { logline: LOGLINE, selfCheck: ["action"], writerName: "홍길동", studentNumber: "20261234" });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.model, "Claude");
    assert.equal(data.elements.action.status, "found");
    assert.deepEqual(data.questions.map(item => item.element), ["stakes", "relationship"]);
    const sent = seen[0];
    assert.ok(!JSON.stringify(sent).includes("홍길동") && !JSON.stringify(sent).includes("20261234"), "name and student number are never sent");
    assert.equal(sent.model, "claude-opus-5-5");
    assert.equal(sent.output_config.format.type, "json_schema");
    assert.equal(sent.output_config.effort, "medium");
    assert.equal(sent.fallbacks, "default");
    assert.ok(!String(sent.system).includes("Reasoning: low"));
    assert.deepEqual(JSON.parse(sent.messages[0].content), { logline: LOGLINE, selfCheck: ["action"], undecided: [] });
  }, CLAUDE);
});

test("Claude path: a refusal or an API error becomes 'ai-failed' so the page shows base questions", async () => {
  await withServers([claudeSays("", "refusal"), claudeSays("", "refusal")], async url => {
    const response = await post(url, { logline: LOGLINE });
    assert.equal(response.status, 502);
  }, CLAUDE);
  await withServers([{ status: 401, body: { type: "error", error: { type: "authentication_error", message: "bad key" } } }], async (url, seen, warnings) => {
    const response = await post(url, { logline: LOGLINE });
    assert.equal(response.status, 502);
    assert.ok(warnings.some(line => line.includes("http-401")));
  }, CLAUDE);
});

test("Claude is chosen only when its key is set", async () => {
  const { configFromEnv } = await import("../server.mjs");
  assert.equal(configFromEnv({ ANTHROPIC_API_KEY: "k" }).provider, "claude");
  assert.equal(configFromEnv({ ANTHROPIC_API_KEY: "k" }).model, "claude-opus-5-5");
  assert.equal(configFromEnv({}).provider, "school");
  assert.equal(configFromEnv({ ANTHROPIC_API_KEY: "k", COACH_AI: "school" }).provider, "school");
});

test("coach asks again when the first answer has too few usable questions", async () => {
  const bad = { found: {}, questions: [{ element: "action", question: "주인공은 친구인가요, 적인가요?" }] };
  const good = { found: {}, questions: [
    { element: "outcome", question: "오디션이 끝날 때 주인공에게서 달라진 것은 무엇인가요?" },
    { element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" },
  ] };
  await withServers([modelSays("not json"), modelSays(good)], async (url, seen) => {
    assert.equal((await (await post(url, { logline: LOGLINE })).json()).questions.length, 2);
    assert.equal(seen.length, 2);
  });
  await withServers([modelSays(bad), modelSays(bad)], async (url, seen, warnings) => {
    const response = await post(url, { logline: LOGLINE });
    assert.equal(response.status, 502);
    assert.equal(seen.length, 2);
    assert.ok(warnings.every(line => !line.includes("오디션")), "student text is not logged");
  });
});

test("coach retries without optional settings when the AI rejects them", async () => {
  const one = { found: {}, questions: [{ element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" }] };
  await withServers([{ status: 400 }, modelSays(one), modelSays(one)], async (url, seen) => {
    assert.equal((await post(url, { logline: LOGLINE })).status, 200);
    assert.equal(seen[1].response_format, undefined);
    assert.equal(seen[2].response_format, undefined, "the second try does not send the rejected settings again");
  });
});

test("one usable question is kept when the second try fails", async () => {
  const one = { found: {}, questions: [{ element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" }] };
  await withServers([modelSays(one), { status: 500 }], async url => {
    const response = await post(url, { logline: LOGLINE });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).questions.length, 1);
  });
});

test("server refuses bad requests and reports when AI is not connected", async () => {
  await withServers([], async url => {
    assert.equal((await post(url, { logline: "짧음" })).status, 400);
    assert.equal((await fetch(`${url}/api/coach`, { method: "POST", body: "{}" })).status, 415);
    assert.equal((await fetch(`${url}/api/coach`)).status, 405);
    assert.equal((await fetch(`${url}/../server.mjs`)).status, 404);
    assert.deepEqual(await (await fetch(`${url}/api/health`)).json(), { ok: true, ai: true, model: "ax-local", codeRequired: false });
  });
  const app = createApp({ page: PAGE, config: { baseUrl: "", apiKey: "", model: "ax-local", timeoutMs: 1000, perMinute: 1, concurrent: 1, waiting: 0 } });
  const url = await listen(app);
  try {
    assert.equal((await post(url, { logline: LOGLINE })).status, 503);
    assert.deepEqual(await (await fetch(`${url}/api/health`)).json(), { ok: true, ai: false, model: null, codeRequired: false });
  } finally { app.close(); }
});

test("requests beyond the waiting line get 'busy' instead of piling up", async () => {
  const good = { found: {}, questions: [
    { element: "stakes", question: "주인공이 오디션에서 떨어지면 무엇을 잃게 되나요?" },
    { element: "outcome", question: "오디션이 끝날 때 주인공에게서 달라진 것은 무엇인가요?" },
  ] };
  await withServers([{ ...modelSays(good), delay: 300 }, { ...modelSays(good), delay: 300 }, modelSays(good)], async url => {
    const statuses = await Promise.all([1, 2, 3].map(() => post(url, { logline: LOGLINE }).then(response => response.status)));
    assert.deepEqual(statuses.sort(), [200, 200, 429]);
  }, { concurrent: 1, waiting: 1 });
});

test("the checklist page is served at the root", { skip: !existsSync(PAGE) && "page not found" }, async () => {
  await withServers([], async url => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /AI 로그라인 코치/);
  });
});

// ---- 로그라인 정리 (compose) ----
const ANSWERS = { character: "연극과 4학년 하린, 무대 공포증", purpose: "졸업 공연 주연", obstacle: "공연 전날 연출가가 비밀을 알아챔", stakes: "무대에 설 기회" };
const postCompose = (url, body) => fetch(`${url}/api/compose`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("compose accepts only answers for known elements, two at least", async () => {
  const { readComposeInput } = await import("../coach.mjs");
  assert.deepEqual(readComposeInput({ answers: { character: " 하린 ", purpose: "주연", action: "" } }), { answers: { character: "하린", purpose: "주연" } });
  assert.equal(readComposeInput({ answers: { character: "하린" } }), null);
  assert.equal(readComposeInput({ answers: { character: "하린", writerName: "홍길동" } }), null);
  assert.equal(readComposeInput({ answers: { character: "가".repeat(201), purpose: "주연" } }), null);
});

test("compose (Claude): draft joins the student's words; missing parts are listed, not filled", async () => {
  const draft = "연극과 4학년 하린은 무대 공포증을 숨긴 채 졸업 공연 주연을 맡으려 하지만, 공연 전날 연출가가 비밀을 알아챈다. 결국 무대에 설 기회를 지키기 위해 선택해야 한다.";
  await withServers([claudeSays({ draft })], async (url, seen) => {
    const response = await postCompose(url, { answers: ANSWERS, writerName: "홍길동" });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.draft, draft);
    assert.equal(data.model, "Claude");
    assert.deepEqual(data.missing, ["action", "relationship", "setting", "outcome"]);
    assert.ok(data.newWords.length <= 2, `few new words: ${data.newWords}`);
    assert.equal(seen[0].output_config.format.schema.required[0], "draft");
    assert.ok(String(seen[0].system).includes("학생이 쓰지 않은"));
    assert.ok(!JSON.stringify(seen[0]).includes("홍길동"));
  }, CLAUDE);
});

test("compose asks again when the draft adds story the student did not write, and reports those words", async () => {
  const invented = "하린은 엄마의 오랜 꿈을 이루려고 뉴욕 브로드웨이 무대에 서려 하지만, 라이벌 배우의 음모에 빠진다.";
  await withServers([claudeSays({ draft: invented }), claudeSays({ draft: invented })], async (url, seen) => {
    const data = await (await postCompose(url, { answers: ANSWERS })).json();
    assert.equal(seen.length, 2, "asked twice");
    assert.ok(data.newWords.includes("엄마의") && data.newWords.includes("브로드웨이"), `flagged: ${data.newWords}`);
  }, CLAUDE);
});

test("compose reports 'not connected' without an AI so the page uses the sentence frame", async () => {
  await withServers([], async url => {
    assert.equal((await postCompose(url, { answers: ANSWERS })).status, 503);
  }, { provider: "claude", apiKey: "" });
});

test("newWords lets conjugated student words pass but still flags invented ones", () => {
  const answers = { character: "연극과 4학년 하린", action: "졸업 공연 주연을 맡는다", purpose: "끝까지 무대에 서고 싶다" };
  const found = newWords("하린은 주연을 맡아 끝까지 무대에 서고 싶지만, 엄마의 반대에 부딪힌다.", answers);
  assert.deepEqual(found, ["엄마의", "반대에"]);
});

test("with a class code, AI routes need it; health says so; a Korean code works", async () => {
  const draft = { draft: "연극과 4학년 하린은 졸업 공연 주연을 맡는다." };
  await withServers([claudeSays(draft)], async (url, seen) => {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.codeRequired, true);
    const send = code => fetch(`${url}/api/compose`, { method: "POST", headers: { "content-type": "application/json", ...(code ? { "x-class-code": encodeURIComponent(code) } : {}) }, body: JSON.stringify({ answers: ANSWERS }) });
    assert.equal((await send("")).status, 401);
    assert.equal((await send("틀린암호")).status, 401);
    assert.equal(seen.length, 0, "no AI call without the right code");
    const check = code => fetch(`${url}/api/check-code`, { method: "POST", headers: { "x-class-code": encodeURIComponent(code) } });
    assert.equal((await check("틀린암호")).status, 401);
    assert.equal((await check(" 시나리오2026 ")).status, 200);
    assert.equal((await send("시나리오2026")).status, 200);
    assert.equal(seen.length, 1);
  }, { ...CLAUDE, classCode: "시나리오2026" });
});

test("without a class code nothing changes and health says no code is needed", async () => {
  await withServers([], async url => {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.codeRequired, false);
    assert.equal((await fetch(`${url}/api/check-code`, { method: "POST" })).status, 200);
  }, CLAUDE);
});

test("too many wrong class codes are slowed down", async () => {
  await withServers([], async url => {
    const statuses = [];
    for (let i = 0; i < 32; i += 1) statuses.push((await fetch(`${url}/api/check-code`, { method: "POST", headers: { "x-class-code": `wrong${i}` } })).status);
    assert.equal(statuses.filter(s => s === 401).length, 30);
    assert.deepEqual(statuses.slice(-2), [429, 429]);
    assert.equal((await fetch(`${url}/api/check-code`, { method: "POST", headers: { "x-class-code": "right" } })).status, 200, "the right code still works");
  }, { ...CLAUDE, classCode: "right" });
});

test("configFromEnv reads CLASS_CODE", async () => {
  const { configFromEnv } = await import("../server.mjs");
  assert.equal(configFromEnv({ ANTHROPIC_API_KEY: "k", CLASS_CODE: " abc " }).classCode, "abc");
  assert.equal(configFromEnv({ ANTHROPIC_API_KEY: "k" }).classCode, "");
});
