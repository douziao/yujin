# 余烬（Yujin）

余烬是一个面向长篇小说创作的本地 AI 工作台，用于统一管理正文、设定、角色、组织、时间线、人物关系、大纲、伏笔和 AI 对话。

## 核心能力

- 作品、分卷和章节管理，支持自动保存、版本历史和全文检索。
- TXT、DOCX 导入，以及 Markdown、TXT、JSON 和 DOCX 导出。
- 角色、种族、组织、世界设定、时间线和人物关系管理。
- 大纲、伏笔、批注、审核、写作目标和操作审计。
- 支持 OpenAI Chat Completions、Anthropic Messages 兼容服务商。
- Prompt、上下文引用、Function Calling、Skill 和 Agent 工具调用。
- RAG 语义检索：Embedding、Qdrant、SQLite FTS5 和混合搜索。
- 多用户登录、作品级权限、加密凭据、版本记录和安全响应头。

## 技术栈

- Node.js `>= 22.5.0`、TypeScript、ES Module
- Express 5、Zod
- Node.js 原生 SQLite，启用 WAL、外键和事务
- 原生 HTML、CSS 和 JavaScript
- Vitest、Supertest 和真实 E2E 测试

## 本地运行

```bash
git clone https://github.com/douziao/yujin.git
cd yujin
npm ci
npm run dev
```

默认访问 `http://127.0.0.1:13210`。本地人工查看可以使用：

```bash
NODE_ENV=development APP_DEV_SKIP_AUTH=true npm run dev
```

公开演示页面（不需要注册，不连接真实账户和数据库）需要显式开启：

```bash
APP_PUBLIC_DEMO=true HOST=0.0.0.0 npm start
```

开启后访问 `/` 或 `/demo`。演示数据只保存在每位访客浏览器的 `localStorage`，适合产品展示；正式部署不要把它当作真实创作数据入口。

使用 GHCR 镜像启动公开演示：

```bash
docker run -d --name yujin-demo -p 13210:13210 \
  -e APP_PUBLIC_DEMO=true \
  -v yujin-demo-data:/app/.data \
  ghcr.io/douziao/yujin:latest
```

生产构建：

```bash
npm run build
npm start
```

首次创建管理员时，必须显式设置 `APP_ALLOW_REGISTRATION=true`，并配置至少 32 个字符的 `APP_SETUP_TOKEN`。创建完成后应关闭注册并重启服务。

## Docker 与 GHCR

官方多架构镜像发布在 GitHub Container Registry：

```text
ghcr.io/douziao/yujin
```

```bash
docker pull ghcr.io/douziao/yujin:latest
```

完整 Compose 配置见 [Docker 部署指南](docs/docker-deployment.md)。镜像由 GitHub Actions 构建，正式发布工作流支持 GitHub Release、`main` 分支推送和手动运行；开发镜像工作流发布 `beta` 与提交 SHA 标签。

## Embedding 与 RAG

RAG 默认关闭。配置 OpenAI-compatible Embedding 服务和 Qdrant 后启用：

```bash
SCRIVERSE_RAG_EMBEDDING_URL=https://embedding.example.com/v1
SCRIVERSE_RAG_EMBEDDING_API_KEY=replace-me
SCRIVERSE_RAG_EMBEDDING_MODEL=text-embedding-model
SCRIVERSE_RAG_EMBEDDING_DIMENSIONS=1536
SCRIVERSE_RAG_VECTOR_URL=http://127.0.0.1:6333
SCRIVERSE_RAG_VECTOR_COLLECTION=yujin_chunks
```

服务启动后，可以在作品设置中同步来源、处理索引队列并执行语义检索。对应 API 为：

- `POST /api/works/:workId/rag/index`
- `POST /api/works/:workId/rag/process`
- `GET /api/works/:workId/rag/search`

当前 `SCRIVERSE_*` 是历史兼容环境变量前缀，不代表仍使用旧品牌；已有 Cookie、存储键、备份路径和数据库内部标识也会继续保留，以避免破坏既有数据。

## CLI

安装 npm 包后使用 `yujin` 命令。

```bash
npm install --global @douziao/yujin
yujin serve --data-dir ./yujin-data
yujin connect https://your-server.example.com
yujin auth login --api-key-file ./api-key.txt
yujin work list
```

运行 `yujin --help` 查看完整命令列表。

## 测试与健康检查

```bash
npm run typecheck
npm test
npm run build
curl http://127.0.0.1:13210/api/health
```

真实 E2E 必须使用隔离数据库：

```bash
DATA_DIR=.data/e2e-isolated PORT=13211 npm run dev
E2E_BASE_URL=http://127.0.0.1:13211/api npm run test:e2e:real
```

## 数据目录

默认数据位于 `.data/`，包含 SQLite 数据库、WAL/SHM 文件、附件和 `master.key`。备份或迁移时必须完整保存这些内容，不要删除或覆盖真实数据目录。

## 许可证

本项目采用 GNU Affero General Public License v3.0 only（`AGPL-3.0-only`）。详见项目许可证文件和 [协作开发规范](docs/CONTRIBUTING.md)。
