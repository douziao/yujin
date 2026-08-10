import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Runtime } from "../../src/app.js";
import { createTestRuntime, seedChapter } from "../helpers.js";

describe("一致性检查 Skill 工作流", () => {
  let runtime: Runtime | null = null;

  afterEach(() => runtime?.close());

  it("完成必需检索并阻止伪造证据写入审核项", async () => {
    let round = 0;
    let chapterId = "";
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "consistency-workflow-model" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function?: { name?: string } }> };
      round += 1;
      if (round === 1) {
        expect(body.tools?.map((tool) => tool.function?.name)).toEqual(["story_index", "read_chapters", "grep", "search_story_entities", "read_character_sections"]);
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
          { id: "read", type: "function", function: { name: "read_chapters", arguments: JSON.stringify({ chapterIds: [chapterId], include: "content" }) } },
          { id: "grep", type: "function", function: { name: "grep", arguments: JSON.stringify({ keyword: "北港", limit: 10 }) } },
          { id: "entities", type: "function", function: { name: "search_story_entities", arguments: JSON.stringify({ query: "北港", categories: ["setting"] }) } }
        ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const content = [
        {
          itemType: "consistency",
          severity: "high",
          title: "有效冲突",
          description: "原文存在相互矛盾的状态描述。",
          evidence: [{ chapterId, chapterTitle: "错误标题也应被规范化", quote: "林舟抵达北港。", supports: "正文原文" }],
          suggestion: "请作者确认。"
        },
        {
          itemType: "consistency",
          severity: "high",
          title: "伪造冲突",
          description: "这条证据不在正文中。",
          evidence: [{ chapterId, quote: "模型虚构的原文" }]
        }
      ];
      return new Response(JSON.stringify({ choices: [{ message: { content: `<json>${JSON.stringify(content)}</json>` } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    runtime = createTestRuntime(fetchMock);
    const seeded = await seedChapter(runtime, "林舟抵达北港。");
    chapterId = String(seeded.chapter.id);
    const workId = String(seeded.work.id);
    const provider = await request(runtime.app).post(`/api/works/${workId}/providers`).send({
      name: "一致性工作流模型",
      baseUrl: "https://consistency-workflow.test/v1",
      apiKey: "sk-consistency-workflow",
      status: "enabled"
    }).expect(201);
    runtime.database.run("UPDATE providers SET connection_status = 'success' WHERE id = ?", provider.body.data.id);
    const model = await request(runtime.app).post(`/api/providers/${provider.body.data.id}/models`).send({
      displayName: "一致性工作流模型",
      modelId: "consistency-workflow-model",
      purposes: ["consistency-check"]
    }).expect(201);
    const task = await request(runtime.app).post(`/api/works/${workId}/tasks`).send({
      taskType: "consistency-check",
      scope: { type: "book" }
    }).expect(201);

    const completed = await request(runtime.app).post(`/api/tasks/${task.body.data.id}/run`).send({ modelId: model.body.data.id }).expect(200);
    expect(completed.body.data.result).toMatchObject({ issueCount: 1, skippedCount: 1 });
    expect(completed.body.data.result.workflowTrace.map((item: { phase: string }) => item.phase)).toEqual(["plan", "retrieve", "verify", "answer"]);
    expect(completed.body.data.result.requiredTools).toEqual(["search_story_entities", "grep", "read_chapters"]);
    expect(completed.body.data.result.toolCalls).toEqual(expect.arrayContaining([
      { name: "search_story_entities", status: "completed" },
      { name: "grep", status: "completed" },
      { name: "read_chapters", status: "completed" }
    ]));
    expect(completed.body.data.result.evidenceAcceptedCount).toBe(1);
    expect(completed.body.data.result.evidenceSkippedCount).toBe(1);

    const reviews = await request(runtime.app).get(`/api/works/${workId}/reviews`).expect(200);
    expect(reviews.body.data).toHaveLength(1);
    expect(reviews.body.data[0]).toMatchObject({ title: "有效冲突", evidence: [{ chapterId, quote: "林舟抵达北港。" }] });
  });
});
