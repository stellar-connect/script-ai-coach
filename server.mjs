// Serves the checklist page and relays POST /api/coach to the school AI. No packages needed.
// Run: node server.mjs "<path to 대본쓰기를위한체크리스트_AI코치.html>"
// Environment: PORT (5180), HOST (127.0.0.1, or 0.0.0.0 when PORT is set)
//   Claude: ANTHROPIC_API_KEY, CLAUDE_MODEL (claude-opus-5-5), CLAUDE_EFFORT (medium)
//   Class code: CLASS_CODE (when set, the AI routes need it in the x-class-code header)
//   School model (later): COACH_AI=school, AX_LLM_BASE_URL | OPENAI_BASE_URL, AX_LLM_API_KEY | OPENAI_API_KEY, AX_LLM_MODEL (ax-local)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { askCoach, composeLogline, readCoachInput, readComposeInput } from "./coach.mjs";

const MAX_BODY = 8 * 1024;

// Claude when ANTHROPIC_API_KEY is set (or COACH_AI=claude); otherwise the school model (COACH_AI=school).
export function configFromEnv(env = process.env) {
  // A whole class can share one campus address, so limits are per server rather than per address.
  const limits = { timeoutMs: 60_000, perMinute: 120, concurrent: 4, waiting: 60, classCode: (env.CLASS_CODE ?? "").trim() };
  const useClaude = env.COACH_AI ? env.COACH_AI === "claude" : Boolean(env.ANTHROPIC_API_KEY);
  if (useClaude) {
    return {
      provider: "claude", label: "Claude",
      apiKey: env.ANTHROPIC_API_KEY ?? "",
      baseUrl: env.ANTHROPIC_BASE_URL ?? "",
      model: env.CLAUDE_MODEL ?? "claude-opus-5-5",
      effort: env.CLAUDE_EFFORT ?? "medium",
      ...limits,
    };
  }
  return {
    provider: "school",
    baseUrl: (env.AX_LLM_BASE_URL ?? env.OPENAI_BASE_URL ?? "").replace(/\/+$/, ""),
    apiKey: env.AX_LLM_API_KEY ?? env.OPENAI_API_KEY ?? "",
    model: env.AX_LLM_MODEL ?? "ax-local",
    ...limits,
  };
}

export function createApp({ page, config = configFromEnv() }) {
  const ready = config.provider === "claude" ? Boolean(config.apiKey) : Boolean(config.baseUrl && config.apiKey);
  const label = config.label ?? config.model;
  const classCode = String(config.classCode ?? "").trim();
  const digest = text => createHash("sha256").update(String(text)).digest();
  // The page sends the code URI-encoded so a Korean code fits in a header.
  const sentCode = request => { const raw = String(request.headers["x-class-code"] ?? ""); try { return decodeURIComponent(raw).trim(); } catch { return raw.trim(); } };
  const codeOk = request => !classCode || timingSafeEqual(digest(sentCode(request)), digest(classCode));
  // Wrong codes are limited across the whole server so the code cannot be guessed quickly.
  let wrong = [];
  const tooManyWrong = () => { const now = Date.now(); wrong = wrong.filter(at => now - at < 60_000); return wrong.length >= 30; };
  const checkCode = (request, response) => {
    if (codeOk(request)) return true;
    if (tooManyWrong()) { sendJson(response, 429, { error: "busy" }); return false; }
    wrong.push(Date.now());
    sendJson(response, 401, { error: "class-code" });
    return false;
  };
  let recent = [];
  let running = 0;
  const queue = [];
  const headers = type => ({ "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  const sendJson = (response, status, value) => {
    if (response.destroyed || response.headersSent) return;
    response.writeHead(status, headers("application/json; charset=utf-8"));
    response.end(JSON.stringify(value));
  };
  const takeTurn = () => {
    if (running < config.concurrent) { running += 1; return Promise.resolve(); }
    if (queue.length >= config.waiting) return null;
    return new Promise(done => queue.push(done));
  };
  const endTurn = () => { const next = queue.shift(); if (next) next(); else running -= 1; };

  // Both AI routes share the same checks, queue and limits.
  async function aiRoute(request, response, read, run, name) {
    if (request.method !== "POST") return sendJson(response, 405, { error: "method" });
    if (!String(request.headers["content-type"] ?? "").startsWith("application/json")) return sendJson(response, 415, { error: "json-only" });
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY) return sendJson(response, 413, { error: "too-long" });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { return sendJson(response, 400, { error: "invalid" }); }
    const input = read(body);
    if (!input) return sendJson(response, 400, { error: "invalid" });
    if (!ready) return sendJson(response, 503, { error: "not-connected" });
    if (!checkCode(request, response)) return;
    const now = Date.now();
    recent = recent.filter(at => now - at < 60_000);
    if (recent.length >= config.perMinute) return sendJson(response, 429, { error: "busy" });
    const turn = takeTurn();
    if (!turn) return sendJson(response, 429, { error: "busy" });
    recent.push(now);
    await turn;
    try {
      if (!response.destroyed) sendJson(response, 200, await run(input, config));
    } catch (error) {
      console.warn(`[${name}] failed: ${error.reason ?? error.name}`);
      sendJson(response, 502, { error: "ai-failed" });
    } finally { endTurn(); }
  }

  return createServer((request, response) => {
    let path;
    try { path = new URL(request.url, "http://local").pathname; } catch { return sendJson(response, 400, { error: "invalid" }); }
    let job;
    if (path === "/api/health") job = sendJson(response, 200, { ok: true, ai: ready, model: ready ? label : null, codeRequired: ready && Boolean(classCode) });
    else if (path === "/api/check-code") {
      if (request.method !== "POST") job = sendJson(response, 405, { error: "method" });
      else if (checkCode(request, response)) job = sendJson(response, 200, { ok: true });
    } else if (path === "/api/coach") job = aiRoute(request, response, readCoachInput, askCoach, "coach");
    else if (path === "/api/compose") job = aiRoute(request, response, readComposeInput, composeLogline, "compose");
    else if (path === "/" || path === "/index.html") {
      job = readFile(page).then(data => {
        response.writeHead(200, headers("text/html; charset=utf-8"));
        response.end(request.method === "HEAD" ? undefined : data);
      });
    } else job = sendJson(response, 404, { error: "not-found" });
    Promise.resolve(job).catch(error => { console.warn(`[server] ${error.code ?? error.name}`); sendJson(response, 500, { error: "server" }); });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const page = resolve(process.argv[2] ?? process.env.CHECKLIST_HTML ?? "대본쓰기를위한체크리스트_AI코치.html");
  const port = Number(process.env.PORT ?? 5180);
  // Hosting services such as AX set PORT and need 0.0.0.0; on this computer it stays local-only.
  const host = process.env.HOST ?? (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
  const config = configFromEnv();
  createApp({ page, config }).listen(port, host, () => {
    console.log(`AI 로그라인 코치: http://${host}:${port}`);
    const connected = config.provider === "claude" ? Boolean(config.apiKey) : Boolean(config.baseUrl && config.apiKey);
    console.log(connected ? `AI 연결: ${config.label ?? config.model} (${config.model})` : "AI 미연결: 기본 질문만 보여 줍니다");
    if (connected) console.log(config.classCode ? "수업 암호: 켜짐 (암호를 넣은 사람만 AI를 씁니다)" : "수업 암호: 꺼짐 (CLASS_CODE를 넣으면 켜집니다)");
  });
}
