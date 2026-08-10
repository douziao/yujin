import { describe, expect, it } from "vitest";
import { Database } from "../../src/database.js";
import { EmbeddingIndexQueue } from "../../src/embedding-index.js";

describe("EmbeddingIndexQueue", () => {
  it("为来源创建幂等任务、领取并完成索引", () => {
    const database = new Database(":memory:");
    database.run(
      `INSERT INTO works (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      "work-embedding",
      "Embedding 测试作品",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z"
    );
    let tick = 0;
    const queue = new EmbeddingIndexQueue(database, () => `2026-01-01T00:00:0${tick++}.000Z`);
    const first = queue.enqueue({ workId: "work-embedding", sourceType: "chapter", sourceId: "chapter-1", version: "1", contentHash: "hash-1" });
    const duplicate = queue.enqueue({ workId: "work-embedding", sourceType: "chapter", sourceId: "chapter-1", version: "1", contentHash: "hash-1" });

    expect(first.queued).toBe(true);
    expect(duplicate).toEqual({ documentId: first.documentId, jobId: null, queued: false });
    const claimed = queue.claimNext();
    expect(claimed).toMatchObject({ id: first.jobId, status: "running", attempts: 1, sourceId: "chapter-1" });
    queue.complete(first.jobId!, 4);
    expect(queue.getDocument("work-embedding", "chapter", "chapter-1")).toMatchObject({ status: "ready", chunkCount: 4 });
    expect(database.get("SELECT status FROM embedding_index_jobs WHERE id = ?", first.jobId)?.status).toBe("succeeded");
    database.close();
  });

  it("内容变化会清理旧块并重新排队，失败任务可延迟重试", () => {
    const database = new Database(":memory:");
    database.run(
      `INSERT INTO works (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      "work-embedding-2",
      "Embedding 测试作品",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z"
    );
    const queue = new EmbeddingIndexQueue(database, () => "2026-01-01T00:00:00.000Z");
    const first = queue.enqueue({ workId: "work-embedding-2", sourceType: "setting", sourceId: "setting-1", contentHash: "hash-1" });
    database.run(
      `INSERT INTO embedding_chunks
       (id, document_id, work_id, source_type, source_id, ordinal, content, content_hash, start_line, end_line, approximate_token_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      "chunk-1", first.documentId, "work-embedding-2", "setting", "setting-1", 0, "旧内容", "hash-1", 1, 1, 3
    );
    const changed = queue.enqueue({ workId: "work-embedding-2", sourceType: "setting", sourceId: "setting-1", contentHash: "hash-2" });
    expect(changed.queued).toBe(true);
    expect(database.get("SELECT COUNT(*) AS count FROM embedding_chunks WHERE document_id = ?", first.documentId)?.count).toBe(0);
    const claimed = queue.claimNext();
    expect(claimed?.id).toBe(changed.jobId);
    queue.fail(changed.jobId!, "上游暂时不可用", "2099-01-01T00:00:00.000Z");
    expect(database.get("SELECT status FROM embedding_index_jobs WHERE id = ?", changed.jobId)?.status).toBe("queued");
    expect(queue.claimNext()).toBeNull();
    database.close();
  });
});
