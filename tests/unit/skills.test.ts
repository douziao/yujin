import { describe, expect, it } from "vitest";
import { createDefaultSkillRegistry, SkillRegistry } from "../../src/skills.js";

describe("SkillRegistry", () => {
  it("注册并按 ID 查询版本化 Skill", () => {
    const registry = createDefaultSkillRegistry();
    expect(registry.list()).toHaveLength(1);
    expect(registry.get("consistency-check")).toMatchObject({ version: 1, outputFormat: "json" });
    expect(registry.get("consistency-check").toolIds).toContain("search_story_entities");
  });

  it("拒绝无效标识符和重复注册", () => {
    const registry = new SkillRegistry();
    const skill = {
      id: "demo-skill",
      version: 1,
      name: "演示",
      description: "演示 Skill",
      systemPrompt: "遵守来源约束。",
      toolIds: ["read_chapters"],
      outputFormat: "markdown" as const
    };
    registry.register(skill);
    expect(() => registry.register(skill)).toThrow("已注册");
    expect(() => registry.register({ ...skill, id: "Bad Skill" })).toThrow("标识符格式无效");
    expect(() => registry.register({ ...skill, id: "another-skill", toolIds: [] })).toThrow("工具列表");
  });
});
