import { describe, expect, it, vi } from "vitest";
import { QdrantVectorStore } from "../../src/vector-store.js";

function response(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("QdrantVectorStore", () => {
  it("创建集合、批量写入并查询向量", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(200, { result: [{ id: "point-1", score: 0.91, payload: { workId: "work-1" } }] }));
    const store = new QdrantVectorStore({
      baseUrl: "http://127.0.0.1:6333/",
      collection: "scriverse_chunks",
      dimensions: 2,
      apiKey: "secret",
      fetcher
    });

    await store.ensureCollection();
    await store.upsert([{ id: "0123456789abcdef0123456789abcdef", vector: [1, 0], payload: { workId: "work-1" } }]);
    const matches = await store.search([1, 0], 5, { must: [{ key: "workId", match: { value: "work-1" } }] });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[0]![0]).toBe("http://127.0.0.1:6333/collections/scriverse_chunks");
    const headers = new Headers(fetcher.mock.calls[1]![1]?.headers);
    expect(headers.get("api-key")).toBe("secret");
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body)).points[0].id).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(matches).toEqual([{ id: "point-1", score: 0.91, payload: { workId: "work-1" } }]);
  });

  it("接受已存在集合并拒绝不安全地址或错误维度", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(409));
    const store = new QdrantVectorStore({ baseUrl: "https://qdrant.example.com", collection: "chunks-v1", dimensions: 2, fetcher });
    await expect(store.ensureCollection()).resolves.toBeUndefined();
    await expect(store.upsert([{ id: "0123456789abcdef0123456789abcdef", vector: [1], payload: {} }])).rejects.toThrow("向量维度不匹配");
    expect(() => new QdrantVectorStore({ baseUrl: "https://qdrant.example.com/?token=x", collection: "chunks-v1", dimensions: 2 })).toThrow("不能包含凭据");
    expect(() => new QdrantVectorStore({ baseUrl: "https://qdrant.example.com", collection: "bad/name", dimensions: 2 })).toThrow("集合名称格式无效");
  });
});
