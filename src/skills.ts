export type SkillOutputFormat = "markdown" | "json";

export type SkillDefinition = {
  id: string;
  version: number;
  name: string;
  description: string;
  systemPrompt: string;
  toolIds: readonly string[];
  outputFormat: SkillOutputFormat;
};

const skillIdPattern = /^[a-z][a-z0-9-]{1,63}$/u;

function validateSkill(skill: SkillDefinition): SkillDefinition {
  if (!skillIdPattern.test(skill.id)) throw new Error("Skill 标识符格式无效");
  if (!Number.isInteger(skill.version) || skill.version < 1) throw new Error("Skill 版本必须为正整数");
  if (!skill.name.trim() || !skill.description.trim() || !skill.systemPrompt.trim()) throw new Error("Skill 元数据不能为空");
  if (skill.toolIds.length === 0 || new Set(skill.toolIds).size !== skill.toolIds.length) throw new Error("Skill 工具列表不能为空或重复");
  return Object.freeze({ ...skill, toolIds: Object.freeze([...skill.toolIds]) });
}

export class SkillRegistry {
  private readonly skills = new Map<string, SkillDefinition>();

  register(skill: SkillDefinition): SkillDefinition {
    const validated = validateSkill(skill);
    if (this.skills.has(validated.id)) throw new Error(`Skill 已注册：${validated.id}`);
    this.skills.set(validated.id, validated);
    return validated;
  }

  get(id: string): SkillDefinition {
    const skill = this.skills.get(id);
    if (!skill) throw new Error(`Skill 不存在：${id}`);
    return skill;
  }

  list(): SkillDefinition[] {
    return [...this.skills.values()].sort((left, right) => left.id.localeCompare(right.id));
  }
}

export const DEFAULT_SKILLS: readonly SkillDefinition[] = Object.freeze([
  {
    id: "consistency-check",
    version: 1,
    name: "章节一致性检查",
    description: "检索正文、人物和设定，输出带来源的事实冲突清单。",
    systemPrompt: "只根据工具返回的作品资料判断冲突；每个结论必须附章节或设定来源。无法找到证据时标记为待确认，不得把推测当作事实。",
    toolIds: ["story_index", "search_story_entities", "grep", "read_chapters", "read_character_sections"],
    outputFormat: "json"
  }
]);

export function createDefaultSkillRegistry(): SkillRegistry {
  const registry = new SkillRegistry();
  for (const skill of DEFAULT_SKILLS) registry.register(skill);
  return registry;
}
