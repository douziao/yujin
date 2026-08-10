import { describe, expect, it } from "vitest";
import { runSkillWorkflow } from "../../src/skill-workflow.js";

describe("Skill workflow", () => {
  it("按 plan、retrieve、verify、answer 顺序执行并保留轨迹", async () => {
    let sequence = "";
    const result = await runSkillWorkflow({
      clock: (() => {
        let index = 0;
        return () => `2026-01-01T00:00:0${index++}.000Z`;
      })(),
      plan: () => { sequence += "p"; return { query: "北港" }; },
      retrieve: (plan) => { sequence += "r"; return [plan.query]; },
      verify: (retrieved) => { sequence += "v"; return retrieved.join(","); },
      answer: (verified) => { sequence += "a"; return verified.toUpperCase(); }
    });
    expect(sequence).toBe("prva");
    expect(result.result).toBe("北港");
    expect(result.trace.map((item) => item.phase)).toEqual(["plan", "retrieve", "verify", "answer"]);
    expect(result.trace.every((item) => item.status === "completed" && item.completedAt)).toBe(true);
  });

  it("阶段失败时停止后续阶段并记录失败原因", async () => {
    let answerCalled = false;
    await expect(runSkillWorkflow({
      plan: () => ({ query: "北港" }),
      retrieve: () => { throw new Error("检索服务不可用"); },
      verify: () => "不会执行",
      answer: () => { answerCalled = true; return "不会执行"; }
    })).rejects.toThrow("检索服务不可用");
    expect(answerCalled).toBe(false);
  });
});
