import { validateEmbeddingVector } from "./embedding.js";

export type VectorPayload = Record<string, string | number | boolean | null | readonly string[]>;

export type VectorPoint = {
  id: string;
  vector: readonly number[];
  payload: VectorPayload;
};

export type VectorMatch = {
  id: string;
  score: number;
  payload: VectorPayload;
};

export type VectorSearchFilter = {
  must?: ReadonlyArray<{ key: string; match: { value: string | number | boolean } }>;
};

export type VectorStore = {
  ensureCollection(): Promise<void>;
  upsert(points: readonly VectorPoint[]): Promise<void>;
  search(vector: readonly number[], limit: number, filter?: VectorSearchFilter): Promise<VectorMatch[]>;
};

export type QdrantVectorStoreOptions = {
  baseUrl: string;
  collection: string;
  dimensions: number;
  apiKey?: string;
  fetcher?: typeof fetch;
  validateEndpoint?: (url: string) => Promise<unknown>;
  timeoutMs?: number;
  maxRetries?: number;
};

function normalizeBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("向量数据库地址必须使用 HTTP 或 HTTPS");
  if (url.username || url.password || url.search || url.hash) throw new Error("向量数据库地址不能包含凭据、查询参数或片段");
  return url.toString().replace(/\/$/u, "");
}

function normalizeCollection(value: string): string {
  const collection = value.trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(collection)) throw new Error("向量集合名称格式无效");
  return collection;
}

function pointId(value: string): string {
  const compact = value.replaceAll("-", "").toLowerCase();
  if (/^[0-9a-f]{32,}$/u.test(compact)) {
    const uuid = compact.slice(0, 32);
    return `${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-${uuid.slice(12, 16)}-${uuid.slice(16, 20)}-${uuid.slice(20)}`;
  }
  throw new Error("Qdrant 点 ID 必须是 UUID 或 32 位十六进制标识");
}

export class QdrantVectorStore implements VectorStore {
  private readonly baseUrl: string;
  private readonly collection: string;
  private readonly dimensions: number;
  private readonly apiKey?: string;
  private readonly fetcher: typeof fetch;
  private readonly validateEndpoint?: (url: string) => Promise<unknown>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: QdrantVectorStoreOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.collection = normalizeCollection(options.collection);
    if (!Number.isInteger(options.dimensions) || options.dimensions < 1) throw new Error("向量维度必须为正整数");
    this.dimensions = options.dimensions;
    this.apiKey = options.apiKey;
    this.fetcher = options.fetcher ?? fetch;
    this.validateEndpoint = options.validateEndpoint;
    this.timeoutMs = Math.min(300_000, Math.max(1_000, Math.trunc(options.timeoutMs ?? 30_000)));
    this.maxRetries = Math.min(5, Math.max(0, Math.trunc(options.maxRetries ?? 2)));
  }

  async ensureCollection(): Promise<void> {
    const response = await this.request(`/collections/${encodeURIComponent(this.collection)}`, {
      method: "PUT",
      body: JSON.stringify({ vectors: { size: this.dimensions, distance: "Cosine" } })
    });
    if (response.status === 409) return;
    await this.assertSuccess(response, "创建向量集合");
  }

  async upsert(points: readonly VectorPoint[]): Promise<void> {
    if (points.length === 0) return;
    const payload = points.map((point) => ({
      id: pointId(point.id),
      vector: validateEmbeddingVector(point.vector, this.dimensions),
      payload: point.payload
    }));
    const response = await this.request(`/collections/${encodeURIComponent(this.collection)}/points?wait=true`, {
      method: "PUT",
      body: JSON.stringify({ points: payload })
    });
    await this.assertSuccess(response, "写入向量");
  }

  async search(vector: readonly number[], limit: number, filter?: VectorSearchFilter): Promise<VectorMatch[]> {
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
    const response = await this.request(`/collections/${encodeURIComponent(this.collection)}/points/search`, {
      method: "POST",
      body: JSON.stringify({
        vector: validateEmbeddingVector(vector, this.dimensions),
        limit: safeLimit,
        with_payload: true,
        ...(filter ? { filter } : {})
      })
    });
    await this.assertSuccess(response, "查询向量");
    const body = await response.json() as unknown;
    const result = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).result
      : null;
    if (!Array.isArray(result)) throw new Error("向量数据库返回结果格式无效");
    return result.flatMap((item): VectorMatch[] => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || typeof row.score !== "number") return [];
      const payload = row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
        ? row.payload as VectorPayload
        : {};
      return [{ id: row.id, score: row.score, payload }];
    });
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    await this.validateEndpoint?.(url);
    const headers = new Headers(init.headers);
    headers.set("content-type", "application/json");
    if (this.apiKey) headers.set("api-key", this.apiKey);
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const response = await this.fetcher(url, { ...init, headers, signal: controller.signal });
        if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429)) return response;
        lastError = new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timer);
      }
      if (attempt < this.maxRetries) await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** attempt));
    }
    throw new Error(`向量数据库请求失败：${lastError instanceof Error ? lastError.message : "网络错误"}`);
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const started = Date.now();
    try {
      await this.ensureCollection();
      return { ok: true, latencyMs: Date.now() - started };
    } catch (error) {
      return { ok: false, latencyMs: Date.now() - started, error: error instanceof Error ? error.message.slice(0, 300) : "向量数据库健康检查失败" };
    }
  }

  private async assertSuccess(response: Response, action: string): Promise<void> {
    if (response.ok) return;
    const text = await response.text();
    throw new Error(`${action}失败：HTTP ${response.status}${text ? ` ${text.slice(0, 300)}` : ""}`);
  }
}
