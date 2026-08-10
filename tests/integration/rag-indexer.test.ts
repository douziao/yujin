import { describe, expect, it } from "vitest";
import { Database } from "../../src/database.js";
import type { EmbeddingProvider } from "../../src/embedding.js";
import { RagIndexer } from "../../src/rag-indexer.js";
import { Store } from "../../src/store.js";
import type { VectorPayload, VectorStore } from "../../src/vector-store.js";

describe("RagIndexer", () => {
  it("同步章节和设定，生成向量并返回带来源的检索结果", async () => {
    const database = new Database(":memory:");
    const store = new Store(database);
    const work = store.createWork({ title: "RAG 作品" });
    const workId = String(work.id);
    const volume = store.createVolume(workId, { title: "第一卷" });
    const chapter = store.createChapter(workId, {
      volumeId: String(volume.id),
      title: "潮汐棱镜",
      content: "潮汐棱镜在北港发光。\n\n林舟记录了这件事。"
    });
    const setting = store.createSetting(workId, {
      title: "北港规则",
      category: "世界",
      content: "北港只在潮汐时开放。"
    });
    const provider: EmbeddingProvider = {
      id: "test",
      model: "test-embedding",
      dimensions: 2,
      async embed(texts) {
        return texts.map(() => [1, 0]);
      }
    };
    const points: Array<{ id: string; payload: VectorPayload }> = [];
    const vectorStore: VectorStore = {
      async ensureCollection() {},
      async upsert(nextPoints) {
        points.push(...nextPoints.map((point) => ({ id: point.id, payload: point.payload })));
      },
      async search() {
        const point = points.find((item) => item.payload.sourceId === chapter.id);
        return point ? [{ id: point.id, score: 0.88, payload: point.payload }] : [];
      }
    };
    const rag = new RagIndexer(store, database, provider, vectorStore);

    expect(rag.syncWork(workId)).toMatchObject({ queued: 2, unchanged: 0 });
    expect(await rag.processPending(10)).toMatchObject({ processed: 2, failed: 0, errors: [], retried: 0 });
    expect(points.length).toBe(2);
    expect(database.get("SELECT status FROM embedding_documents WHERE work_id = ? AND source_id = ?", workId, String(chapter.id))?.status).toBe("ready");
    expect(database.get("SELECT COUNT(*) AS count FROM embedding_chunks WHERE work_id = ?", workId)?.count).toBe(2);

    const retrieved = await rag.retrieve(workId, "潮汐棱镜");
    expect(retrieved).toEqual([expect.objectContaining({
      workId,
      sourceType: "chapter",
      sourceId: chapter.id,
      title: "潮汐棱镜",
      score: 0.88
    })]);
    expect(rag.syncWork(workId)).toEqual({ queued: 0, unchanged: 2 });
    expect(setting.id).toBeTruthy();
    database.close();
  });
});
