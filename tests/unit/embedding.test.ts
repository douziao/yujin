import { describe, expect, it } from "vitest";
import { cosineSimilarity, OpenAiCompatibleEmbeddingProvider, splitTextForEmbedding, validateEmbeddingVector } from "../../src/embedding.js";
import { evaluateRagRetrieval } from "../../src/rag-evaluation.js";

const source = { workId: "work-1", sourceType: "chapter", sourceId: "chapter-1", title: "第一章", version: "3" };

describe("embedding primitives", () => {
  it("按段落切分并保留来源、行号和稳定哈希", () => {
    const text = "第一段内容。\r\n\r\n第二段内容。\n\n第三段内容。";
    const first = splitTextForEmbedding(text, source, { maximumCharacters: 256, overlapCharacters: 0 });
    const second = splitTextForEmbedding(text, source, { maximumCharacters: 256, overlapCharacters: 0 });

    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      workId: "work-1",
      sourceType: "chapter",
      sourceId: "chapter-1",
      startLine: 1,
      endLine: 5,
      ordinal: 0,
      content: "第一段内容。\n\n第二段内容。\n\n第三段内容。"
    });
    expect(first[0]!.chunkId).toBe(second[0]!.chunkId);
    expect(first[0]!.contentHash).toHaveLength(64);
    expect(first[0]!.approximateTokenCount).toBeGreaterThan(0);
  });

  it("过长段落按字符切分并保留重叠内容", () => {
    const text = "甲".repeat(500);
    const chunks = splitTextForEmbedding(text, source, { maximumCharacters: 256, overlapCharacters: 32 });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => [...chunk.content].length <= 256)).toBe(true);
    expect(chunks[0]!.content.slice(-32)).toBe(chunks[1]!.content.slice(0, 32));
    expect(chunks.every((chunk) => chunk.startLine === 1 && chunk.endLine === 1)).toBe(true);
  });

  it("处理空白输入和无效向量", () => {
    expect(splitTextForEmbedding("\n  \r\n", source)).toEqual([]);
    expect(() => validateEmbeddingVector([1, 2], 3)).toThrow("向量维度不匹配");
    expect(() => validateEmbeddingVector([1, Number.NaN])).toThrow("有限数值");
  });

  it("计算等维向量的余弦相似度", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(() => cosineSimilarity([1], [1, 0])).toThrow("等维向量");
  });

  it("计算 Recall、MRR 和 nDCG", () => {
    const result = evaluateRagRetrieval([
      { id: "a", query: "甲", relevantSourceIds: ["source-1"] },
      { id: "b", query: "乙", relevantSourceIds: ["source-2"] }
    ], new Map([
      ["a", ["source-x", "source-1"]],
      ["b", ["source-y"]]
    ]), 2);
    expect(result).toMatchObject({ caseCount: 2, recallAtK: 0.5, meanReciprocalRank: 0.25 });
    expect(result.ndcgAtK).toBeGreaterThan(0);
  });

  it("调用 OpenAI-compatible Embedding 接口并按 index 恢复顺序", async () => {
    const fetcher = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: "text-embedding-test", input: ["甲", "乙"] });
      return new Response(JSON.stringify({ data: [
        { index: 1, embedding: [0, 1] },
        { index: 0, embedding: [1, 0] }
      ] }), { status: 200 });
    };
    const provider = new OpenAiCompatibleEmbeddingProvider({
      baseUrl: "https://embedding.example.com/v1",
      apiKey: "secret",
      model: "text-embedding-test",
      dimensions: 2,
      fetcher
    });
    await expect(provider.embed(["甲", "乙"])).resolves.toEqual([[1, 0], [0, 1]]);
  });

  it("对临时网络失败执行有限重试并注入超时信号", async () => {
    let attempts = 0;
    const fetcher = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      attempts += 1;
      expect(init?.signal).toBeDefined();
      if (attempts < 3) throw new Error("temporary network failure");
      return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), { status: 200 });
    };
    const provider = new OpenAiCompatibleEmbeddingProvider({
      baseUrl: "https://embedding.example.com/v1",
      apiKey: "secret",
      model: "text-embedding-test",
      dimensions: 2,
      fetcher,
      timeoutMs: 1000,
      maxRetries: 2
    });
    await expect(provider.embed(["重试"])).resolves.toEqual([[1, 0]]);
    expect(attempts).toBe(3);
  });
});
