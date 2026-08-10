import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createRuntime, type Runtime } from "../../src/app.js";
import { CredentialVault } from "../../src/credential-vault.js";
import { createTestRuntime, seedChapter } from "../helpers.js";

describe("RAG API", () => {
  let runtime: Runtime | null = null;

  afterEach(() => {
    runtime?.close();
    runtime = null;
  });

  it("未配置向量服务时拒绝 RAG 操作而不影响普通搜索", async () => {
    runtime = createTestRuntime();
    const seeded = await seedChapter(runtime);
    await request(runtime.app).post(`/api/works/${seeded.work.id}/rag/index`).send({}).expect(503).expect((response) => {
      expect(response.body.error.code).toBe("RAG_NOT_CONFIGURED");
    });
  });

  it("就绪检查报告 RAG 依赖状态", async () => {
    runtime = createTestRuntime();
    await request(runtime.app).get("/api/ready").expect(200).expect((response) => {
      expect(response.body.data).toMatchObject({ status: "ready", checks: { database: { ok: true } } });
    });
  });

  it("配置向量服务后支持索引、处理和带来源检索", async () => {
    let storedPayload: Record<string, string | number | boolean | null | readonly string[]> | null = null;
    const vault = new CredentialVault("test-master-secret-with-at-least-32-characters");
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/embeddings")) {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        return new Response(JSON.stringify({ data: body.input.map((_text, index) => ({ index, embedding: [1, 0] })) }), { status: 200 });
      }
      if (url.includes("/points/search")) {
        return new Response(JSON.stringify({ result: storedPayload ? [{ id: "01234567-89ab-cdef-0123-456789abcdef", score: 0.97, payload: storedPayload }] : [] }), { status: 200 });
      }
      if (url.includes("/points")) {
        const body = JSON.parse(String(init?.body)) as { points: Array<{ payload: Record<string, string | number | boolean | null | readonly string[]> }> };
        storedPayload = body.points[0]?.payload ?? null;
      }
      return new Response("{}", { status: 200 });
    });
    runtime = createRuntime({
      databasePath: ":memory:",
      masterSecret: "test-master-secret-with-at-least-32-characters",
      disableUserAuth: true,
      serveUi: false,
      fetchImpl,
      rag: {
        embeddingBaseUrl: "https://embedding.example.com/v1",
        embeddingCredential: vault.encrypt("embedding-secret"),
        embeddingModel: "test-embedding",
        embeddingDimensions: 2,
        vectorBaseUrl: "https://qdrant.example.com",
        vectorCollection: "scriverse_chunks"
      }
    });
    const seeded = await seedChapter(runtime, "潮汐棱镜在北港发光。\n\n林舟记录了这件事。");
    const index = await request(runtime.app).post(`/api/works/${seeded.work.id}/rag/index`).send({}).expect(202);
    expect(index.body.data).toMatchObject({ queued: 1, unchanged: 0 });
    await request(runtime.app).post(`/api/works/${seeded.work.id}/rag/process`).send({ limit: 2 }).expect(200).expect((response) => {
      expect(response.body.data).toMatchObject({ processed: 1, failed: 0, errors: [], retried: 0 });
      expect(Number(response.body.data.durationMs)).toBeGreaterThanOrEqual(0);
    });
    await request(runtime.app).get(`/api/works/${seeded.work.id}/rag/status`).expect(200).expect((response) => {
      expect(response.body.data).toMatchObject({
        configured: true,
        documents: { total: 1, ready: 1, failed: 0 },
        jobs: { queued: 0, running: 0, failed: 0 }
      });
      expect(Number(response.body.data.chunks)).toBeGreaterThan(0);
      expect(response.body.data.embedding).toMatchObject({ model: "test-embedding", dimensions: 2, staleDocuments: 0 });
    });
    await request(runtime.app).get(`/api/works/${seeded.work.id}/rag/search`).query({ q: "潮汐棱镜" }).expect(200).expect((response) => {
      expect(response.body.data).toEqual([expect.objectContaining({ sourceId: seeded.chapter.id, score: 0.97 })]);
    });
    expect(fetchImpl).toHaveBeenCalled();
    await request(runtime.app).post(`/api/works/${seeded.work.id}/rag/evaluate`).send({
      cases: [{ id: "case-1", query: "潮汐棱镜", relevantSourceIds: [String(seeded.chapter.id)] }],
      limit: 3
    }).expect(200).expect((response) => {
      expect(response.body.data).toMatchObject({ caseCount: 1, recallAtK: 1, meanReciprocalRank: 1 });
    });
  });

  it("将语义检索结果注入普通 AI Prompt", async () => {
    let workId = "";
    let completionSeen = false;
    const vault = new CredentialVault("test-master-secret-with-at-least-32-characters");
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/embeddings")) {
        return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), { status: 200 });
      }
      if (url.includes("/points/search")) {
        return new Response(JSON.stringify({ result: [{
          id: "01234567-89ab-cdef-0123-456789abcdef",
          score: 0.91,
          payload: {
            chunkId: "chunk-rag-chat",
            workId,
            sourceType: "chapter",
            sourceId: "chapter-rag-chat",
            title: "第一章 北港",
            content: "北港的潮汐棱镜在夜里发光。",
            startLine: 1,
            endLine: 1,
            sourceVersion: "1"
          }
        }] }), { status: 200 });
      }
      if (url.endsWith("/chat/completions")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: unknown }> };
        expect(JSON.stringify(body.messages)).toContain("<rag_retrieval>");
        expect(JSON.stringify(body.messages)).toContain("北港的潮汐棱镜在夜里发光");
        completionSeen = true;
        return new Response(JSON.stringify({ choices: [{ message: { content: "已参考作品资料。" } }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    runtime = createRuntime({
      databasePath: ":memory:",
      masterSecret: "test-master-secret-with-at-least-32-characters",
      disableUserAuth: true,
      serveUi: false,
      fetchImpl,
      rag: {
        embeddingBaseUrl: "https://embedding.example.com/v1",
        embeddingCredential: vault.encrypt("embedding-secret"),
        embeddingModel: "test-embedding",
        embeddingDimensions: 2,
        vectorBaseUrl: "https://qdrant.example.com",
        vectorCollection: "scriverse_chunks"
      }
    });
    const seeded = await seedChapter(runtime, "北港正文。");
    workId = String(seeded.work.id);
    const provider = await request(runtime.app).post(`/api/works/${workId}/providers`).send({
      name: "RAG 对话模型",
      baseUrl: "https://chat.example.com/v1",
      apiKey: "sk-rag-chat",
      status: "enabled"
    }).expect(201);
    runtime.database.run("UPDATE providers SET connection_status = 'success' WHERE id = ?", provider.body.data.id);
    const model = await request(runtime.app).post(`/api/providers/${provider.body.data.id}/models`).send({
      displayName: "RAG 对话模型",
      modelId: "rag-chat-model",
      purposes: ["chat"]
    }).expect(201);
    await request(runtime.app).post(`/api/works/${workId}/suggestions`).send({
      taskType: "chat",
      instruction: "北港的潮汐棱镜有什么信息？",
      scope: { type: "none" },
      modelId: model.body.data.id
    }).expect(201);
    expect(completionSeen).toBe(true);
  });
});
