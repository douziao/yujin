import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, type Runtime } from "../../src/app.js";

describe("公开演示工作台", () => {
  let runtime: Runtime | null = null;

  afterEach(() => {
    runtime?.close();
    runtime = null;
  });

  it("默认保持登录入口且不公开演示路由", async () => {
    runtime = createRuntime({
      databasePath: ":memory:",
      masterSecret: "public-demo-disabled-system-test-secret",
      serveUi: true
    });

    const page = await request(runtime.app).get("/").expect(200);
    await request(runtime.app).get("/demo").expect(404);

    expect(page.text).toContain('id="auth-view"');
    expect(page.text).not.toContain("公开演示工作台");
  });

  it("显式开启后让根地址进入独立演示页", async () => {
    runtime = createRuntime({
      databasePath: ":memory:",
      masterSecret: "public-demo-enabled-system-test-secret",
      serveUi: true,
      publicDemo: true
    });

    const root = await request(runtime.app).get("/").expect(200);
    const demo = await request(runtime.app).get("/demo").expect(200);
    const script = await request(runtime.app).get("/demo.js?v=20260811-public-demo-v1").expect(200);
    const styles = await request(runtime.app).get("/demo.css?v=20260811-public-demo-v1").expect(200);

    expect(root.headers["cache-control"]).toBe("no-store");
    expect(root.text).toBe(demo.text);
    expect(root.text).toContain("公开演示工作台");
    expect(root.text).toContain("PROMPT · RAG · AGENT");
    expect(root.text).toContain("Embedding");
    expect(root.text).toContain("Function Calling");
    expect(root.text).toContain("Skill");
    expect(root.text).toContain("版本历史");
    expect(root.text).toContain("完整功能矩阵");
    expect(root.text).toContain("Token 与任务");
    expect(root.text).toContain("数据仅保存在本机");
    expect(script.text).toContain('localStorage.getItem(key)');
    expect(script.text).not.toContain('fetch("/api/');
    expect(script.text).not.toContain("fetch('/api/");
    expect(styles.text).toContain("@media (max-width: 700px)");
  });
});
