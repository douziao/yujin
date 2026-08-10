import { createHash } from "node:crypto";

export type EmbeddingProvider = {
  readonly id: string;
  readonly model: string;
  readonly dimensions: number;
  embed(texts: readonly string[]): Promise<readonly number[][]>;
};

export type OpenAiCompatibleEmbeddingProviderOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  fetcher?: typeof fetch;
  validateEndpoint?: (url: string) => Promise<unknown>;
  timeoutMs?: number;
  maxRetries?: number;
};

export type EmbeddingSource = {
  workId: string;
  sourceType: string;
  sourceId: string;
  title?: string;
  version?: string;
};

export type EmbeddingChunk = EmbeddingSource & {
  chunkId: string;
  ordinal: number;
  content: string;
  contentHash: string;
  startLine: number;
  endLine: number;
  approximateTokenCount: number;
};

export type EmbeddingChunkOptions = {
  maximumCharacters?: number;
  overlapCharacters?: number;
};

export type EmbeddingProviderHealth = {
  ok: boolean;
  latencyMs: number;
  error?: string;
};

type TextBlock = {
  content: string;
  startLine: number;
  endLine: number;
};

const DEFAULT_MAXIMUM_CHARACTERS = 1_800;
const DEFAULT_OVERLAP_CHARACTERS = 240;

function normalizedText(value: string): string {
  return value.replace(/\r\n?/gu, "\n").trim();
}

function approximateTokenCount(value: string): number {
  const compact = value.replace(/\s+/gu, "");
  const chineseCharacters = compact.match(/[\p{Script=Han}]/gu)?.length ?? 0;
  const nonChinese = compact.replace(/[\p{Script=Han}]/gu, " ");
  const words = nonChinese.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return chineseCharacters + words;
}

export function hashEmbeddingContent(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function chunkId(source: EmbeddingSource, ordinal: number, hash: string): string {
  return createHash("sha256")
    .update(`${source.workId}\n${source.sourceType}\n${source.sourceId}\n${source.version ?? ""}\n${ordinal}\n${hash}`, "utf8")
    .digest("hex");
}

function splitLongBlock(block: TextBlock, maximumCharacters: number, overlapCharacters: number): TextBlock[] {
  const characters = [...block.content];
  const step = Math.max(1, maximumCharacters - overlapCharacters);
  const result: TextBlock[] = [];
  for (let start = 0; start < characters.length; start += step) {
    const content = characters.slice(start, start + maximumCharacters).join("").trim();
    if (content) result.push({ ...block, content });
  }
  return result;
}

function textBlocks(value: string, maximumCharacters: number, overlapCharacters: number): TextBlock[] {
  const lines = normalizedText(value).split("\n");
  const blocks: TextBlock[] = [];
  let startLine: number | null = null;
  let contentLines: string[] = [];
  const flush = (endLine: number): void => {
    if (startLine === null) return;
    const content = contentLines.join("\n").trim();
    if (content) {
      const block = { content, startLine, endLine };
      blocks.push(...(content.length > maximumCharacters
        ? splitLongBlock(block, maximumCharacters, overlapCharacters)
        : [block]));
    }
    startLine = null;
    contentLines = [];
  };
  lines.forEach((line, index) => {
    if (/^[\t\p{Zs}\uFEFF]*$/u.test(line)) {
      flush(index);
      return;
    }
    if (startLine === null) startLine = index + 1;
    contentLines.push(line);
  });
  flush(lines.length);
  return blocks;
}

function blockLength(blocks: readonly TextBlock[]): number {
  return blocks.reduce((total, block, index) => total + block.content.length + (index > 0 ? 2 : 0), 0);
}

export function splitTextForEmbedding(
  value: string,
  source: EmbeddingSource,
  options: EmbeddingChunkOptions = {}
): EmbeddingChunk[] {
  const maximumCharacters = Math.max(256, Math.trunc(options.maximumCharacters ?? DEFAULT_MAXIMUM_CHARACTERS));
  const overlapCharacters = Math.min(
    maximumCharacters - 1,
    Math.max(0, Math.trunc(options.overlapCharacters ?? DEFAULT_OVERLAP_CHARACTERS))
  );
  const blocks = textBlocks(value, maximumCharacters, overlapCharacters);
  const chunks: EmbeddingChunk[] = [];
  let current: TextBlock[] = [];
  const append = (): void => {
    if (!current.length) return;
    const content = current.map((block) => block.content).join("\n\n").trim();
    const hash = hashEmbeddingContent(content);
    const ordinal = chunks.length;
    chunks.push({
      ...source,
      chunkId: chunkId(source, ordinal, hash),
      ordinal,
      content,
      contentHash: hash,
      startLine: current[0]!.startLine,
      endLine: current[current.length - 1]!.endLine,
      approximateTokenCount: approximateTokenCount(content)
    });
  };
  for (const block of blocks) {
    if (current.length && blockLength([...current, block]) > maximumCharacters) {
      append();
      const overlap: TextBlock[] = [];
      let overlapLength = 0;
      for (let index = current.length - 1; index >= 0; index -= 1) {
        const candidate = current[index]!;
        const nextLength = overlapLength + candidate.content.length + (overlap.length ? 2 : 0);
        if (nextLength > overlapCharacters) break;
        overlap.unshift(candidate);
        overlapLength = nextLength;
      }
      current = overlap;
    }
    current.push(block);
  }
  append();
  return chunks;
}

export function validateEmbeddingVector(vector: readonly number[], dimensions?: number): number[] {
  if (dimensions !== undefined && vector.length !== dimensions) {
    throw new Error(`向量维度不匹配：期望 ${dimensions}，实际 ${vector.length}`);
  }
  if (vector.length === 0 || vector.some((value) => !Number.isFinite(value))) {
    throw new Error("Embedding 向量必须包含有限数值");
  }
  return [...vector];
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length || left.length === 0) throw new Error("余弦相似度要求两个非空等维向量");
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index]!;
    const rightValue = right[index]!;
    if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue)) throw new Error("向量必须包含有限数值");
    dot += leftValue * rightValue;
    leftNorm += leftValue * leftValue;
    rightNorm += rightValue * rightValue;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly id = "openai-compatible-embedding";
  readonly model: string;
  readonly dimensions: number;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly validateEndpoint?: (url: string) => Promise<unknown>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: OpenAiCompatibleEmbeddingProviderOptions) {
    const baseUrl = new URL(options.baseUrl);
    if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") throw new Error("Embedding 地址必须使用 HTTP 或 HTTPS");
    if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) throw new Error("Embedding 地址不能包含凭据、查询参数或片段");
    if (!options.apiKey.trim()) throw new Error("Embedding API 密钥不能为空");
    if (!options.model.trim()) throw new Error("Embedding 模型不能为空");
    if (!Number.isInteger(options.dimensions) || options.dimensions < 1) throw new Error("Embedding 维度必须为正整数");
    this.endpoint = `${baseUrl.toString().replace(/\/$/u, "")}/embeddings`;
    this.apiKey = options.apiKey;
    this.model = options.model.trim();
    this.dimensions = options.dimensions;
    this.fetcher = options.fetcher ?? fetch;
    this.validateEndpoint = options.validateEndpoint;
    this.timeoutMs = Math.min(300_000, Math.max(1_000, Math.trunc(options.timeoutMs ?? 30_000)));
    this.maxRetries = Math.min(5, Math.max(0, Math.trunc(options.maxRetries ?? 2)));
  }

  async embed(texts: readonly string[]): Promise<readonly number[][]> {
    if (texts.length === 0) return [];
    if (texts.length > 128) throw new Error("单次 Embedding 最多处理 128 个文本");
    if (texts.some((text) => !text.trim())) throw new Error("Embedding 文本不能为空");
    await this.validateEndpoint?.(this.endpoint);
    const requestBody = JSON.stringify({ model: this.model, input: [...texts] });
    let response: Response | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        response = await this.fetcher(this.endpoint, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
          body: requestBody,
          signal: controller.signal
        });
        if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429)) break;
        lastError = new Error(`Embedding 请求失败：HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timer);
      }
      if (attempt < this.maxRetries) await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** attempt));
    }
    if (!response) throw new Error(`Embedding 请求失败：${lastError instanceof Error ? lastError.message : "网络错误"}`);
    if (!response.ok) throw new Error(`Embedding 请求失败：HTTP ${response.status}`);
    const body = await response.json() as unknown;
    const data = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).data
      : null;
    if (!Array.isArray(data) || data.length !== texts.length) throw new Error("Embedding 响应数量无效");
    const ordered = data
      .flatMap((item): Array<{ index: number; embedding: readonly number[] }> => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return [];
        const row = item as Record<string, unknown>;
        if (!Number.isInteger(row.index) || !Array.isArray(row.embedding)) return [];
        return [{ index: Number(row.index), embedding: row.embedding.filter((value): value is number => typeof value === "number") }];
      })
      .sort((left, right) => left.index - right.index);
    if (ordered.length !== texts.length || ordered.some((item, index) => item.index !== index)) {
      throw new Error("Embedding 响应索引无效");
    }
    return ordered.map((item) => validateEmbeddingVector(item.embedding, this.dimensions));
  }

  async healthCheck(): Promise<EmbeddingProviderHealth> {
    const started = Date.now();
    try {
      await this.embed(["health check"]);
      return { ok: true, latencyMs: Date.now() - started };
    } catch (error) {
      return { ok: false, latencyMs: Date.now() - started, error: error instanceof Error ? error.message.slice(0, 300) : "Embedding 健康检查失败" };
    }
  }
}
