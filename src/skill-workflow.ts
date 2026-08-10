export type SkillWorkflowPhase = "plan" | "retrieve" | "verify" | "answer" | "failed";

export type SkillWorkflowTrace = {
  phase: SkillWorkflowPhase;
  status: "running" | "completed" | "failed";
  startedAt: string;
  completedAt?: string;
  error?: string;
};

export type SkillWorkflowResult<Result> = {
  result: Result;
  trace: SkillWorkflowTrace[];
};

export type SkillWorkflowOptions<Plan, Retrieved, Verified, Result> = {
  clock?: () => string;
  plan: () => Promise<Plan> | Plan;
  retrieve: (plan: Plan) => Promise<Retrieved> | Retrieved;
  verify: (retrieved: Retrieved) => Promise<Verified> | Verified;
  answer: (verified: Verified) => Promise<Result> | Result;
};

export async function runSkillWorkflow<Plan, Retrieved, Verified, Result>(
  options: SkillWorkflowOptions<Plan, Retrieved, Verified, Result>
): Promise<SkillWorkflowResult<Result>> {
  const clock = options.clock ?? (() => new Date().toISOString());
  const trace: SkillWorkflowTrace[] = [];
  const runPhase = async <Value>(phase: Exclude<SkillWorkflowPhase, "failed">, action: () => Promise<Value> | Value): Promise<Value> => {
    const item: SkillWorkflowTrace = { phase, status: "running", startedAt: clock() };
    trace.push(item);
    try {
      const value = await action();
      item.status = "completed";
      item.completedAt = clock();
      return value;
    } catch (error) {
      item.status = "failed";
      item.completedAt = clock();
      item.error = error instanceof Error ? error.message.slice(0, 500) : "Skill 工作流阶段失败";
      trace.push({ phase: "failed", status: "failed", startedAt: clock(), completedAt: clock(), error: item.error });
      throw error;
    }
  };
  const plan = await runPhase("plan", options.plan);
  const retrieved = await runPhase("retrieve", () => options.retrieve(plan));
  const verified = await runPhase("verify", () => options.verify(retrieved));
  const result = await runPhase("answer", () => options.answer(verified));
  return { result, trace };
}
