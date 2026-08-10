import type { Database, Row } from "./database.js";
import {
  hashEmbeddingContent,
  splitTextForEmbedding,
  type EmbeddingChunk,
  type EmbeddingProvider,
  type EmbeddingSource
} from "./embedding.js";
import { EmbeddingIndexQueue, type EmbeddingIndexJob } from "./embedding-index.js";
import type { Store } from "./store.js";
import type { VectorMatch, VectorPayload, VectorSearchFilter, VectorStore } from "./vector-store.js";
import { evaluateRagRetrieval, type RagEvaluationCase, type RagEvaluationResult } from "./rag-evaluation.js";
import { logger, sanitizeError } from "./logger.js";

type RagSource = EmbeddingSource & { content: string };

export type RagRetrievedChunk = {
  chunkId: string;
  workId: string;
  sourceType: string;
  sourceId: string;
  title: string;
  content: string;
  score: number;
  startLine: number;
  endLine: number;
  sourceVersion: string;
};

export type RagSyncResult = {
  queued: number;
  unchanged: number;
};

export type RagProcessResult = {
  processed: number;
  failed: number;
  durationMs: number;
  errors: string[];
  retried: number;
};

export type RagStatus = {
  configured: true;
  workId: string;
  documents: { total: number; queued: number; indexing: number; ready: number; failed: number };
  chunks: number;
  jobs: { queued: number; running: number; failed: number };
  updatedAt: string | null;
  embedding: { provider: string; model: string; dimensions: number; fingerprint: string; staleDocuments: number };
};

function stringPayload(payload: VectorPayload, key: string): string {
  return typeof payload[key] === "string" ? String(payload[key]) : "";
}

function numberPayload(payload: VectorPayload, key: string): number {
  return typeof payload[key] === "number" ? Number(payload[key]) : 0;
}

function sourceFromPayload(match: VectorMatch): RagRetrievedChunk | null {
  const payload = match.payload;
  const chunkId = stringPayload(payload, "chunkId");
  const workId = stringPayload(payload, "workId");
  const sourceType = stringPayload(payload, "sourceType");
  const sourceId = stringPayload(payload, "sourceId");
  const content = stringPayload(payload, "content");
  if (!chunkId || !workId || !sourceType || !sourceId || !content) return null;
  return {
    chunkId,
    workId,
    sourceType,
    sourceId,
    title: stringPayload(payload, "title"),
    content,
    score: match.score,
    startLine: numberPayload(payload, "startLine"),
    endLine: numberPayload(payload, "endLine"),
    sourceVersion: stringPayload(payload, "sourceVersion")
  };
}

function isRetryableIndexError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /网络|超时|AbortError|HTTP (408|429|5\d\d)/iu.test(message);
}

export class RagIndexer {
  readonly queue: EmbeddingIndexQueue;
  readonly embeddingFingerprint: string;

  constructor(
    private readonly store: Store,
    private readonly database: Database,
    private readonly provider: EmbeddingProvider,
    private readonly vectorStore: VectorStore,
    queue?: EmbeddingIndexQueue
  ) {
    this.queue = queue ?? new EmbeddingIndexQueue(database);
    this.embeddingFingerprint = hashEmbeddingContent(`${provider.id}\n${provider.model}\n${provider.dimensions}`);
  }

  syncWork(workId: string): RagSyncResult {
    this.store.getWork(workId);
    const sources = this.listSources(workId);
    let queued = 0;
    for (const source of sources) {
      const existing = this.queue.getDocument(workId, source.sourceType, source.sourceId);
      const stale = existing?.status === "ready" && Number(this.database.get<Row>(
        `SELECT COUNT(*) AS count FROM embedding_chunks
         WHERE document_id = ? AND (embedding_model <> ? OR embedding_dimensions <> ?)`,
        existing.id,
        this.provider.model,
        this.provider.dimensions
      )?.count ?? 0) > 0;
      const receipt = this.queue.enqueue({
        workId: source.workId,
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        title: source.title,
        version: source.version,
        contentHash: hashEmbeddingContent(source.content),
        ...(stale ? { force: true } : {})
      });
      if (receipt.queued) queued += 1;
    }
    return { queued, unchanged: sources.length - queued };
  }

  getStatus(workId: string): RagStatus {
    this.store.getWork(workId);
    const documents = this.database.all<Row>(
      `SELECT status, COUNT(*) AS count, COALESCE(SUM(chunk_count), 0) AS chunks, MAX(updated_at) AS updated_at
       FROM embedding_documents WHERE work_id = ? GROUP BY status`,
      workId
    );
    const documentCounts = { total: 0, queued: 0, indexing: 0, ready: 0, failed: 0 };
    let chunks = 0;
    let updatedAt: string | null = null;
    let staleDocuments = 0;
    for (const row of documents) {
      const status = String(row.status) as keyof Omit<RagStatus["documents"], "total">;
      const count = Number(row.count ?? 0);
      if (status in documentCounts) documentCounts[status] = count;
      documentCounts.total += count;
      chunks += Number(row.chunks ?? 0);
      const timestamp = typeof row.updated_at === "string" ? row.updated_at : null;
      if (timestamp && (!updatedAt || timestamp > updatedAt)) updatedAt = timestamp;
    }
    staleDocuments = Number(this.database.get<Row>(
      `SELECT COUNT(*) AS count FROM embedding_documents document
       WHERE document.work_id = ? AND document.status = 'ready'
       AND document.chunk_count > 0
       AND EXISTS (SELECT 1 FROM embedding_chunks chunk WHERE chunk.document_id = document.id
         AND (chunk.embedding_model <> ? OR chunk.embedding_dimensions <> ?))`,
      workId,
      this.provider.model,
      this.provider.dimensions
    )?.count ?? 0);
    const jobs = this.database.all<Row>(
      `SELECT status, COUNT(*) AS count FROM embedding_index_jobs WHERE work_id = ? GROUP BY status`,
      workId
    );
    const jobCounts = { queued: 0, running: 0, failed: 0 };
    for (const row of jobs) {
      const status = String(row.status) as keyof typeof jobCounts;
      if (status in jobCounts) jobCounts[status] = Number(row.count ?? 0);
    }
    return {
      configured: true,
      workId,
      documents: documentCounts,
      chunks,
      jobs: jobCounts,
      updatedAt,
      embedding: { provider: this.provider.id, model: this.provider.model, dimensions: this.provider.dimensions, fingerprint: this.embeddingFingerprint, staleDocuments }
    };
  }

  async healthCheck(): Promise<{ ok: boolean; embedding: unknown; vector: unknown; fingerprint: string }> {
    const embedding = typeof (this.provider as EmbeddingProvider & { healthCheck?: () => Promise<unknown> }).healthCheck === "function"
      ? await (this.provider as EmbeddingProvider & { healthCheck: () => Promise<unknown> }).healthCheck()
      : { ok: true };
    const vector = typeof (this.vectorStore as VectorStore & { healthCheck?: () => Promise<unknown> }).healthCheck === "function"
      ? await (this.vectorStore as VectorStore & { healthCheck: () => Promise<unknown> }).healthCheck()
      : { ok: true };
    return { ok: Boolean((embedding as { ok?: unknown }).ok && (vector as { ok?: unknown }).ok), embedding, vector, fingerprint: this.embeddingFingerprint };
  }

  async processPending(limit = 4): Promise<RagProcessResult> {
    const safeLimit = Math.min(32, Math.max(1, Math.trunc(limit)));
    const started = Date.now();
    let processed = 0;
    let failed = 0;
    const errors: string[] = [];
    let retried = 0;
    await this.vectorStore.ensureCollection();
    for (let index = 0; index < safeLimit; index += 1) {
      const job = this.queue.claimNext();
      if (!job) break;
      try {
        const source = this.resolveSource(job);
        const chunks = splitTextForEmbedding(source.content, source);
        const vectors = await this.provider.embed(chunks.map((chunk) => chunk.content));
        if (vectors.length !== chunks.length) throw new Error("Embedding 返回数量与文本块不一致");
        await this.vectorStore.upsert(chunks.map((chunk, chunkIndex) => ({
          id: chunk.chunkId,
          vector: vectors[chunkIndex]!,
          payload: this.chunkPayload(chunk)
        })));
        this.replaceChunks(job, chunks);
        this.queue.complete(job.id, chunks.length);
        processed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Embedding 索引失败";
        const retryAt = isRetryableIndexError(error) && job.attempts < 3
          ? new Date(Date.now() + 1_000 * 2 ** Math.max(0, job.attempts - 1)).toISOString()
          : undefined;
        this.queue.fail(job.id, message, retryAt);
        if (retryAt) retried += 1;
        errors.push(message.slice(0, 300));
        logger.warn("rag.index_job.failed", { workId: job.workId, jobId: job.id, attempts: job.attempts, error: sanitizeError(error) });
        failed += 1;
      }
    }
    const result = { processed, failed, durationMs: Date.now() - started, errors, retried };
    logger.info("rag.index_batch.completed", { limit: safeLimit, ...result });
    return result;
  }

  async retrieve(workId: string, query: string, limit = 8): Promise<RagRetrievedChunk[]> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) return [];
    const [queryVector] = await this.provider.embed([normalizedQuery]);
    if (!queryVector) return [];
    const filter: VectorSearchFilter = { must: [{ key: "workId", match: { value: workId } }] };
    const matches = await this.vectorStore.search(queryVector, limit, filter);
    return matches.flatMap((match) => {
      const chunk = sourceFromPayload(match);
      return chunk && chunk.workId === workId ? [chunk] : [];
    });
  }

  async evaluate(workId: string, cases: readonly RagEvaluationCase[], limit = 8): Promise<RagEvaluationResult> {
    this.store.getWork(workId);
    const retrieved = new Map<string, readonly string[]>();
    for (const item of cases) {
      const chunks = await this.retrieve(workId, item.query, limit);
      retrieved.set(item.id, chunks.map((chunk) => chunk.sourceId));
    }
    return evaluateRagRetrieval(cases, retrieved, limit);
  }

  private listSources(workId: string): RagSource[] {
    const tree = this.store.getWorkTree(workId);
    const volumes = Array.isArray(tree.volumes) ? tree.volumes : [];
    const chapters = volumes.flatMap((volume) => {
      if (!volume || typeof volume !== "object" || Array.isArray(volume)) return [];
      const items = (volume as Record<string, unknown>).chapters;
      return Array.isArray(items) ? items : [];
    });
    const chapterSources = chapters.flatMap((item): RagSource[] => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const chapter = item as Record<string, unknown>;
      const sourceId = typeof chapter.id === "string" ? chapter.id : "";
      if (!sourceId) return [];
      return [{
        workId,
        sourceType: "chapter",
        sourceId,
        title: typeof chapter.title === "string" ? chapter.title : "",
        version: String(chapter.versionNo ?? ""),
        content: typeof chapter.content === "string" ? chapter.content : ""
      }];
    });
    const settingSources = this.store.listSettings(workId, true).flatMap((setting): RagSource[] => {
      const sourceId = typeof setting.id === "string" ? setting.id : "";
      if (!sourceId) return [];
      return [{
        workId,
        sourceType: "setting",
        sourceId,
        title: typeof setting.title === "string" ? setting.title : "",
        version: String(setting.versionNo ?? ""),
        content: `${String(setting.title ?? "")}\n${String(setting.content ?? "")}`.trim()
      }];
    });
    return [...chapterSources, ...settingSources].filter((source) => source.content.trim());
  }

  private resolveSource(job: EmbeddingIndexJob): RagSource {
    if (job.sourceType === "chapter") {
      const chapter = this.store.getChapter(job.sourceId);
      if (String(chapter.workId) !== job.workId) throw new Error("章节不属于当前作品");
      return {
        workId: job.workId,
        sourceType: job.sourceType,
        sourceId: job.sourceId,
        title: String(chapter.title ?? ""),
        version: String(chapter.versionNo ?? ""),
        content: String(chapter.content ?? "")
      };
    }
    if (job.sourceType === "setting") {
      const setting = this.store.getSetting(job.sourceId);
      if (String(setting.workId) !== job.workId) throw new Error("设定不属于当前作品");
      return {
        workId: job.workId,
        sourceType: job.sourceType,
        sourceId: job.sourceId,
        title: String(setting.title ?? ""),
        version: String(setting.versionNo ?? ""),
        content: `${String(setting.title ?? "")}\n${String(setting.content ?? "")}`.trim()
      };
    }
    throw new Error(`暂不支持的 Embedding 来源类型：${job.sourceType}`);
  }

  private chunkPayload(chunk: EmbeddingChunk): VectorPayload {
    return {
      chunkId: chunk.chunkId,
      workId: chunk.workId,
      sourceType: chunk.sourceType,
      sourceId: chunk.sourceId,
      title: chunk.title ?? "",
      sourceVersion: chunk.version ?? "",
      content: chunk.content,
      ordinal: chunk.ordinal,
      startLine: chunk.startLine,
      endLine: chunk.endLine
    };
  }

  private replaceChunks(job: EmbeddingIndexJob, chunks: readonly EmbeddingChunk[]): void {
    this.database.transaction(() => {
      this.database.run("DELETE FROM embedding_chunks WHERE document_id = ?", job.documentId);
      const insert = this.database.raw.prepare(
        `INSERT INTO embedding_chunks
         (id, document_id, work_id, source_type, source_id, ordinal, content, content_hash, start_line, end_line, approximate_token_count, embedding_model, embedding_dimensions, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const timestamp = new Date().toISOString();
      for (const chunk of chunks) {
        insert.run(
          chunk.chunkId,
          job.documentId,
          chunk.workId,
          chunk.sourceType,
          chunk.sourceId,
          chunk.ordinal,
          chunk.content,
          chunk.contentHash,
          chunk.startLine,
          chunk.endLine,
          chunk.approximateTokenCount,
          this.provider.model,
          this.provider.dimensions,
          timestamp
        );
      }
    });
  }
}
