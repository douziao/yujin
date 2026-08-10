import type { Database, Row } from "./database.js";
import type { EmbeddingSource } from "./embedding.js";
import { id, now } from "./utils.js";

export type EmbeddingIndexSourceInput = EmbeddingSource & {
  contentHash: string;
  force?: boolean;
};

export type EmbeddingIndexQueueReceipt = {
  documentId: string;
  jobId: string | null;
  queued: boolean;
};

export type EmbeddingIndexJob = {
  id: string;
  documentId: string;
  workId: string;
  status: "queued" | "running" | "succeeded" | "failed";
  attempts: number;
  availableAt: string;
  error: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  sourceType: string;
  sourceId: string;
  sourceVersion: string;
  contentHash: string;
};

export type EmbeddingIndexDocument = {
  id: string;
  workId: string;
  sourceType: string;
  sourceId: string;
  sourceVersion: string;
  contentHash: string;
  status: "queued" | "indexing" | "ready" | "failed";
  chunkCount: number;
  error: string;
  createdAt: string;
  updatedAt: string;
};

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function mapDocument(row: Row): EmbeddingIndexDocument {
  return {
    id: String(row.id),
    workId: String(row.work_id),
    sourceType: String(row.source_type),
    sourceId: String(row.source_id),
    sourceVersion: String(row.source_version ?? ""),
    contentHash: String(row.content_hash),
    status: String(row.status) as EmbeddingIndexDocument["status"],
    chunkCount: Number(row.chunk_count ?? 0),
    error: String(row.error ?? ""),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapJob(row: Row): EmbeddingIndexJob {
  return {
    id: String(row.id),
    documentId: String(row.document_id),
    workId: String(row.work_id),
    status: String(row.status) as EmbeddingIndexJob["status"],
    attempts: Number(row.attempts ?? 0),
    availableAt: String(row.available_at),
    error: String(row.error ?? ""),
    createdAt: String(row.created_at),
    startedAt: nullableString(row.started_at),
    finishedAt: nullableString(row.finished_at),
    sourceType: String(row.source_type),
    sourceId: String(row.source_id),
    sourceVersion: String(row.source_version ?? ""),
    contentHash: String(row.content_hash)
  };
}

export class EmbeddingIndexQueue {
  constructor(private readonly db: Database, private readonly clock: () => string = now) {}

  enqueue(input: EmbeddingIndexSourceInput): EmbeddingIndexQueueReceipt {
    const timestamp = this.clock();
    return this.db.transaction(() => {
      const existing = this.db.get<Row>(
        `SELECT * FROM embedding_documents WHERE work_id = ? AND source_type = ? AND source_id = ?`,
        input.workId,
        input.sourceType,
        input.sourceId
      );
      if (existing) {
        const document = mapDocument(existing);
        if (!input.force && document.contentHash === input.contentHash
          && document.sourceVersion === (input.version ?? "")
          && document.status !== "failed") {
          return { documentId: document.id, jobId: null, queued: false };
        }
        this.db.run(
          `UPDATE embedding_documents
           SET source_version = ?, content_hash = ?, status = 'queued', chunk_count = 0, error = '', updated_at = ?
           WHERE id = ?`,
          input.version ?? "",
          input.contentHash,
          timestamp,
          document.id
        );
        this.db.run(
          `DELETE FROM embedding_index_jobs WHERE document_id = ? AND status IN ('queued', 'running')`,
          document.id
        );
        this.db.run("DELETE FROM embedding_chunks WHERE document_id = ?", document.id);
        const jobId = id("embedding-job");
        this.db.run(
          `INSERT INTO embedding_index_jobs
           (id, document_id, work_id, status, attempts, available_at, error, created_at)
           VALUES (?, ?, ?, 'queued', 0, ?, '', ?)`,
          jobId,
          document.id,
          input.workId,
          timestamp,
          timestamp
        );
        return { documentId: document.id, jobId, queued: true };
      }

      const documentId = id("embedding-document");
      const jobId = id("embedding-job");
      this.db.run(
        `INSERT INTO embedding_documents
         (id, work_id, source_type, source_id, source_version, content_hash, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
        documentId,
        input.workId,
        input.sourceType,
        input.sourceId,
        input.version ?? "",
        input.contentHash,
        timestamp,
        timestamp
      );
      this.db.run(
        `INSERT INTO embedding_index_jobs
         (id, document_id, work_id, status, attempts, available_at, error, created_at)
         VALUES (?, ?, ?, 'queued', 0, ?, '', ?)`,
        jobId,
        documentId,
        input.workId,
        timestamp,
        timestamp
      );
      return { documentId, jobId, queued: true };
    });
  }

  claimNext(): EmbeddingIndexJob | null {
    const timestamp = this.clock();
    return this.db.transaction(() => {
      const row = this.db.get<Row>(
        `SELECT job.*, document.source_type, document.source_id, document.source_version, document.content_hash
         FROM embedding_index_jobs job
         JOIN embedding_documents document ON document.id = job.document_id
         WHERE job.status = 'queued' AND job.available_at <= ?
         ORDER BY job.created_at, job.id
         LIMIT 1`,
        timestamp
      );
      if (!row) return null;
      this.db.run(
        `UPDATE embedding_index_jobs SET status = 'running', attempts = attempts + 1, started_at = ?, error = '' WHERE id = ?`,
        timestamp,
        String(row.id)
      );
      this.db.run("UPDATE embedding_documents SET status = 'indexing', error = '', updated_at = ? WHERE id = ?", timestamp, String(row.document_id));
      return mapJob({ ...row, status: "running", attempts: Number(row.attempts ?? 0) + 1, started_at: timestamp, error: "" });
    });
  }

  complete(jobId: string, chunkCount: number): void {
    if (!Number.isInteger(chunkCount) || chunkCount < 0) throw new Error("索引块数量必须为非负整数");
    const timestamp = this.clock();
    this.db.transaction(() => {
      const job = this.db.get<Row>("SELECT document_id FROM embedding_index_jobs WHERE id = ?", jobId);
      if (!job) throw new Error("Embedding 索引任务不存在");
      this.db.run(
        `UPDATE embedding_index_jobs SET status = 'succeeded', error = '', finished_at = ? WHERE id = ?`,
        timestamp,
        jobId
      );
      this.db.run(
        `UPDATE embedding_documents SET status = 'ready', chunk_count = ?, error = '', updated_at = ? WHERE id = ?`,
        chunkCount,
        timestamp,
        String(job.document_id)
      );
    });
  }

  fail(jobId: string, error: string, retryAt?: string): void {
    const timestamp = this.clock();
    this.db.transaction(() => {
      const job = this.db.get<Row>("SELECT document_id FROM embedding_index_jobs WHERE id = ?", jobId);
      if (!job) throw new Error("Embedding 索引任务不存在");
      const status = retryAt ? "queued" : "failed";
      this.db.run(
        `UPDATE embedding_index_jobs SET status = ?, error = ?, available_at = COALESCE(?, available_at), finished_at = ? WHERE id = ?`,
        status,
        error.slice(0, 1000),
        retryAt ?? null,
        retryAt ? null : timestamp,
        jobId
      );
      this.db.run(
        `UPDATE embedding_documents SET status = ?, error = ?, updated_at = ? WHERE id = ?`,
        retryAt ? "queued" : "failed",
        error.slice(0, 1000),
        timestamp,
        String(job.document_id)
      );
    });
  }

  getDocument(workId: string, sourceType: string, sourceId: string): EmbeddingIndexDocument | null {
    const row = this.db.get<Row>(
      "SELECT * FROM embedding_documents WHERE work_id = ? AND source_type = ? AND source_id = ?",
      workId,
      sourceType,
      sourceId
    );
    return row ? mapDocument(row) : null;
  }
}
