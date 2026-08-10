import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { startLocalServer, type RunningLocalServer } from "../../src/server-runtime.js";

type Json = Record<string, unknown>;
type MockServer = { server: ReturnType<typeof createServer>; url: string; close: () => Promise<void> };

const dataRoot = join(process.cwd(), ".data");
await mkdir(dataRoot, { recursive: true });
const isolatedDirectory = await mkdtemp(join(dataRoot, "e2e-rag-"));
let running: RunningLocalServer | null = null;
let embedding: MockServer | null = null;
let vector: MockServer | null = null;
let ai: MockServer | null = null;
const vectorPayloads: Json[] = [];
let observedRagPrompt = "";

async function readBody(request: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) as Json : {};
}

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>): Promise<MockServer> {
  const server = createServer((request, response) => { void handler(request, response); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock server failed to start");
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  };
}

async function api<T = Json>(baseUrl: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const payload = response.status === 204 ? null : await response.json() as Json;
  if (!response.ok) throw new Error(`${method} ${path} failed with ${response.status}: ${JSON.stringify(payload)}`);
  return (payload?.data ?? payload) as T;
}

const embeddingServer = await listen(async (request, response) => {
  if (request.url !== "/v1/embeddings" || request.method !== "POST") { response.writeHead(404).end(); return; }
  const body = await readBody(request);
  const inputs = Array.isArray(body.input) ? body.input : [];
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ data: inputs.map((_value, index) => ({ index, embedding: [1, 0] })) }));
});
embedding = embeddingServer;

const vectorServer = await listen(async (request, response) => {
  if (request.url?.startsWith("/collections/") && request.method === "PUT" && request.url.endsWith("/points?wait=true")) {
    const body = await readBody(request);
    const points = Array.isArray(body.points) ? body.points : [];
    vectorPayloads.push(...points.flatMap((point) => {
      if (!point || typeof point !== "object" || Array.isArray(point)) return [];
      const payload = (point as Json).payload;
      return payload && typeof payload === "object" && !Array.isArray(payload) ? [payload as Json] : [];
    }));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end("{}");
    return;
  }
  if (request.url?.startsWith("/collections/") && request.method === "PUT") { response.writeHead(200).end("{}"); return; }
  if (request.url?.includes("/points/search") && request.method === "POST") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ result: vectorPayloads.slice(0, 5).map((payload, index) => ({ id: `${"0123456789abcdef0123456789abcdef".slice(0, 31)}${index}`, score: 0.95 - index / 100, payload })) }));
    return;
  }
  response.writeHead(404).end();
});
vector = vectorServer;

const aiServer = await listen(async (request, response) => {
  if (request.url === "/v1/models") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "e2e-rag-chat" }] }));
    return;
  }
  if (request.url === "/v1/chat/completions" && request.method === "POST") {
    const body = await readBody(request);
    observedRagPrompt = JSON.stringify(body.messages ?? body);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "已依据作品资料回答。" } }] }));
    return;
  }
  response.writeHead(404).end();
});
ai = aiServer;

try {
  running = await startLocalServer({
    host: "127.0.0.1",
    port: 0,
    dataDirectory: isolatedDirectory,
    databasePath: join(isolatedDirectory, "novel.db"),
    env: {
      NODE_ENV: "development",
      APP_DEV_SKIP_AUTH: "true",
      APP_ALLOW_PRIVATE_AI_ENDPOINTS: "true",
      APP_UPDATE_CHECK_INTERVAL_MINUTES: "1000000",
      SCRIVERSE_RAG_EMBEDDING_URL: `${embeddingServer.url}/v1`,
      SCRIVERSE_RAG_EMBEDDING_API_KEY: "e2e-embedding-key",
      SCRIVERSE_RAG_EMBEDDING_MODEL: "e2e-embedding",
      SCRIVERSE_RAG_EMBEDDING_DIMENSIONS: "2",
      SCRIVERSE_RAG_VECTOR_URL: vectorServer.url,
      SCRIVERSE_RAG_VECTOR_COLLECTION: "e2e_rag_chunks"
    }
  });
  const baseUrl = `${running.url}/api`;
  const health = await api<Json>(baseUrl, "GET", "/health");
  assert.equal(health.status, "ok");
  const work = await api<Json>(baseUrl, "POST", "/works", { title: "真实 RAG E2E 作品", author: "E2E" });
  const workId = String(work.id);
  const volume = await api<Json>(baseUrl, "POST", `/works/${workId}/volumes`, { title: "第一卷" });
  const chapter = await api<Json>(baseUrl, "POST", `/works/${workId}/chapters`, {
    volumeId: String(volume.id),
    title: "第一章 北港",
    content: "北港的潮汐棱镜在夜里发光，林舟把记录留在旧信旁。"
  });

  const queued = await api<Json>(baseUrl, "POST", `/works/${workId}/rag/index`, {});
  assert.equal(Number(queued.queued), 1);
  const processed = await api<Json>(baseUrl, "POST", `/works/${workId}/rag/process`, { limit: 8 });
  assert.equal(Number(processed.processed), 1);
  const status = await api<Json>(baseUrl, "GET", `/works/${workId}/rag/status`);
  assert.equal(status.configured, true);
  assert.equal((status.documents as Json).ready, 1);
  assert.ok(Number(status.chunks) > 0);
  const search = await api<Json[]>(baseUrl, "GET", `/works/${workId}/rag/search?q=${encodeURIComponent("潮汐棱镜")}`);
  assert.equal(String(search[0]?.sourceId), String(chapter.id));

  const provider = await api<Json>(baseUrl, "POST", `/works/${workId}/providers`, {
    name: "E2E RAG AI",
    baseUrl: `${aiServer.url}/v1`,
    apiKey: "e2e-ai-key",
    status: "enabled"
  });
  await api<Json>(baseUrl, "POST", `/providers/${String(provider.id)}/test`, {});
  const model = await api<Json>(baseUrl, "POST", `/providers/${String(provider.id)}/models`, {
    displayName: "E2E RAG 模型",
    modelId: "e2e-rag-chat",
    purposes: ["chat"]
  });
  await api<Json>(baseUrl, "POST", `/works/${workId}/suggestions`, {
    taskType: "chat",
    instruction: "潮汐棱镜有什么信息？",
    scope: { type: "none" },
    modelId: String(model.id)
  });
  assert.match(observedRagPrompt, /<rag_retrieval>/u);
  assert.match(observedRagPrompt, /潮汐棱镜/u);
  console.log("[e2e] rag: real service indexing, retrieval, and prompt injection passed");
} finally {
  if (running) await running.close();
  for (const server of [embedding, vector, ai]) {
    if (server) await server.close();
  }
  await rm(isolatedDirectory, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
