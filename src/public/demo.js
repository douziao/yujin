(() => {
  const key = "yujin-public-demo-v1";
  const initialState = { chapters: 12, entities: 38, progress: 68, messages: [] };
  let state = initialState;
  try {
    const cached = JSON.parse(localStorage.getItem(key) || "null");
    if (cached && typeof cached === "object") state = { ...initialState, ...cached };
  } catch {
    localStorage.removeItem(key);
  }
  const $ = (selector) => document.querySelector(selector);
  const toast = (message) => { const node = $("#demo-toast"); node.textContent = message; node.classList.add("show"); setTimeout(() => node.classList.remove("show"), 2200); };
  const persist = () => localStorage.setItem(key, JSON.stringify(state));
  const chapterData = ["第 12 章 灰烬中的回声", "第 11 章 观测会的名单", "第 10 章 太阳历法", "第 9 章 电车站"];
  const renderChapters = (target) => { const node = $(target); if (!node) return; node.innerHTML = chapterData.map((title, index) => `<button class="chapter-item${index === 0 ? " active" : ""}" type="button"><span>${title}</span><small>${index === 0 ? "正在编辑" : `${(index + 8) * 820} 字`}</small></button>`).join(""); };
  const renderEntities = () => { $("#entity-grid").innerHTML = [["人物", "林默", "主角 · 7 条关系"], ["人物", "沈遥", "调查员 · 5 条关系"], ["组织", "观测会", "秘密组织 · 3 条线索"], ["设定", "太阳历法", "世界规则 · 已锁定"], ["地点", "烬城", "核心场景 · 12 次出现"], ["种族", "灰烬民", "族群设定 · 待补充"]].map(([type, title, desc]) => `<button class="entity-card" type="button"><span>${type}</span><strong>${title}</strong><small>${desc}</small></button>`).join(""); };
  const renderTimeline = () => { $("#timeline-list").innerHTML = [["长夜纪元 07 年", "观测会在烬城建立地下档案库", "已确认"], ["长夜纪元 09 年", "林默收到第一封无署名来信", "已确认"], ["时间待定", "太阳历法的真正用途", "候选事件"], ["长夜纪元 10 年", "电车站火灾与沈遥失踪", "待补证据"]].map(([time, title, status]) => `<article class="timeline-item"><time>${time}</time><div><strong>${title}</strong><span>${status}</span></div></article>`).join(""); $("#foreshadow-list").innerHTML = ["太阳不会从东方升起", "观测会的第十三席", "沈遥手里的旧钥匙", "灰烬民的失语症"].map((item, i) => `<button type="button" class="foreshadow-item"><span class="foreshadow-bar ${i < 2 ? "done" : ""}"></span>${item}<small>${i < 2 ? "已回收" : "待回收"}</small></button>`).join(""); };
  const render = () => { $("#stat-chapters").textContent = state.chapters; $("#stat-entities").textContent = state.entities; $("#progress-label").textContent = `${state.progress}%`; $("#progress-bar").style.width = `${state.progress}%`; renderChapters("#overview-chapters"); renderChapters("#chapter-list"); renderEntities(); renderTimeline(); $("#word-count").textContent = `${($("#chapter-content")?.value || "").replace(/\s/g, "").length} 字`; };
  document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => { document.querySelectorAll("[data-tab], [data-panel]").forEach((node) => node.classList.remove("active")); button.classList.add("active"); $(`[data-panel="${button.dataset.tab}"]`).classList.add("active"); }));
  document.addEventListener("click", (event) => { const button = event.target.closest("button[data-action]"); if (!button) return; const action = button.dataset.action; if (action === "new-chapter") { state.chapters += 1; state.progress = Math.min(99, state.progress + 1); toast("已创建演示章节，修改仅保存在当前浏览器"); } else if (action === "new-entity") { state.entities += 1; toast("已添加演示实体"); } else if (action === "new-event") toast("已添加时间线候选事件"); else if (action === "save-chapter") { state.messages.push("chapter-saved"); toast("章节已保存并生成一个本地版本"); $("#save-state").textContent = "刚刚保存 · 本地演示"; } else if (action === "version") toast("版本历史：v12 当前 · v11 2 小时前 · v10 昨天"); else if (action === "run-agent") { $("#trace-list").insertAdjacentHTML("afterbegin", "<li><b>Agent</b><span>continuity-check 已完成，发现 1 个待确认线索</span></li>"); toast("Agent 已完成一次受限工具调用"); } else if (action === "sync-index") { $("#index-status-title").textContent = "正在同步语义索引"; setTimeout(() => { $("#index-status-title").textContent = "语义索引已就绪"; toast("Embedding 与向量索引同步完成"); }, 700); } else if (action === "save-settings") toast("演示设置已保存"); else if (action === "open-prose") document.querySelector('[data-tab="prose"]').click(); render(); persist(); });
  $("#chapter-content").addEventListener("input", () => { $("#word-count").textContent = `${$("#chapter-content").value.replace(/\s/g, "").length} 字`; });
  $("#chapter-search").addEventListener("input", (event) => {
    const query = event.target.value.trim().toLowerCase();
    document.querySelectorAll("#chapter-list .chapter-item").forEach((item) => { item.hidden = !item.textContent.toLowerCase().includes(query); });
  });
  $("#chapter-list").addEventListener("click", (event) => {
    const item = event.target.closest(".chapter-item");
    if (!item) return;
    document.querySelectorAll("#chapter-list .chapter-item").forEach((node) => node.classList.toggle("active", node === item));
    $("#chapter-title").value = item.querySelector("span").textContent;
    toast(`已打开${item.querySelector("span").textContent}`);
  });
  $("#entity-grid").addEventListener("click", (event) => {
    const item = event.target.closest(".entity-card");
    if (item) toast(`已打开${item.querySelector("strong").textContent}详情与版本记录`);
  });
  document.querySelectorAll(".graph-node").forEach((node) => node.addEventListener("click", () => toast(`已聚焦${node.textContent}的关系网络`)));
  $("#foreshadow-list").addEventListener("click", (event) => {
    const item = event.target.closest(".foreshadow-item");
    if (!item) return;
    const bar = item.querySelector(".foreshadow-bar");
    bar.classList.toggle("done");
    item.querySelector("small").textContent = bar.classList.contains("done") ? "已回收" : "待回收";
    toast("伏笔状态已更新");
  });
  document.querySelectorAll(".settings-grid select, .settings-grid input").forEach((control) => control.addEventListener("change", () => toast("演示配置已更新，点击保存后生效")));
  document.querySelectorAll("[data-demo-feature]").forEach((button) => button.addEventListener("click", () => toast(`${button.dataset.demoFeature}：演示入口已打开`)));
  $("#chat-form").addEventListener("submit", (event) => { event.preventDefault(); const input = $("#chat-input"); const text = input.value.trim(); if (!text) return; $("#chat-messages").insertAdjacentHTML("beforeend", `<div class="message user">${text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]))}</div><div class="message assistant">已检索 6 个语义片段，并调用读取章节工具。演示 Agent 建议：先核对时间线中的“时间待定”事件，再决定是否写入正文。</div>`); input.value = ""; toast("已完成一次 Prompt → Embedding → RAG → Agent 演示"); });
  $("#reset-demo").addEventListener("click", () => { localStorage.removeItem(key); location.reload(); });
  render();
})();
