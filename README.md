# 赛博朋克2091

夜之城文字角色扮演游戏。你可以自建角色或选择预设角色，用自由文字交涉、潜入或战斗。模型扮演 NPC 并讲述现场，规则引擎核对伤势、战利品和人际关系等变化。自由行动通常经过 **Planner（规划）→ Narrator（叙事）→ Extract（提取变更）**，再由规则引擎校验并结算。

[文档索引](docs/README.md) · [玩法与机制](docs/gameplay-mechanics.md) · [存档与恢复](docs/save-and-recovery.md) · [创意工坊](docs/workshop-authoring.md) · [创伤小组会籍](docs/trauma-membership.md)

## 本地启动

使用 Node.js 24+ 和 pnpm 12（[package.json](package.json) 指定 `12.14.0`）。以下命令均在仓库根目录执行。

```bash
pnpm install
pnpm pick-assets --source "解包目录"  # 首次准备素材时替换为实际路径
pnpm dev                             # http://127.0.0.1:5177
```

- **素材**：`apps/web/public/assets/local/` 不随 Git 分发。`pick-assets` 从已有的解包目录生成界面和音频素材及索引，默认是仅供本机使用的 `demo` 档。缺少素材时不会自动生成演示资源。已有完整素材可跳过生成，运行 `pnpm check-assets` 核对。
- **网页配置**：首次使用时，浏览器按 [config.example.json](config.example.json) 初始化空连接列表，不覆盖已有配置。进入「设置 → 模型连接」添加连接，再指定叙事模型和辅助模型，两者可以共用一个连接。
- **命令行评测**：`pnpm eval --offline` 使用固定回复，不调用外部模型。`pnpm eval` 默认读取仓库根目录的 `config.json`（已被 Git 忽略），会调用模型。网页不读取此文件，启动游戏无需创建它。不要把密钥写进随网页打包的示例配置。

## 数据与网络请求

- **本地数据**：存档、角色卡、预设、图片和模型配置（含密钥）保存在当前浏览器、当前站点的 IndexedDB。开发与预览端口不同，数据不互通。清除网站数据会删除本地记录；换浏览器、换站点或清理前，请在「读取存档 → 导出备份」保存 JSON。导入会新建存档。
- **模型请求**：浏览器对跨域公网 HTTP(S) 模型地址直接使用同源 `/api/proxy`，不会先直连失败再重发。请求内容和鉴权信息会经过代理并发往模型服务商；[代理处理函数](functions/api/proxy.ts) 不记录或保存这些内容。只在可信站点使用自己的密钥。同源、本机和内网地址由浏览器直连，跨域时需让上游允许页面来源（CORS）。
- **创意工坊**：本地编辑和 JSON 导入不依赖社区服务。发布到社区后，其他人可浏览和下载数据包；线上工坊用 D1 保存已发布的 JSON 包及可选封面。发布管理密钥保存在浏览器 `localStorage`，请另行备份。

## 项目结构

游戏无需独立后端进程。浏览器运行时在页面内处理游戏逻辑和存档请求，服务端只提供模型代理和社区工坊。

| 目录               | 职责                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `apps/web`         | React + Vite 界面，通过 [transport.ts](apps/web/src/api/transport.ts) 接入 `@cp/runtime/browser`           |
| `packages/runtime` | Hono 内存路由（`app.fetch`）、IndexedDB 存储、回合事件和模型适配；另导出 `@cp/runtime/llm` 供 CLI 评测使用 |
| `packages/core`    | 规则结算、日志重放、状态投影与叙事编排                                                                     |
| `packages/content` | 世界观、人物、地点、装备、义体和任务等静态数据                                                             |
| `functions/api`    | Cloudflare Pages Functions：`/api/proxy` 与 `/api/community-workshop/*`                                    |
| `tools`            | 素材处理、数据校验、模型评测和发布脚本                                                                     |

`core` 与 `content` 是纯逻辑包，不依赖 React、Hono 或 Node.js 内置模块。

## 检查、构建与部署

```bash
pnpm check     # 类型检查、Biome、内容数据校验
pnpm build     # 先运行 check-assets，通过后构建到 apps/web/dist
pnpm preview   # 预览构建产物，默认 http://127.0.0.1:5178
```

**开发与预览**：`pnpm dev` 和 `pnpm preview` 都通过 [Vite 中间件](apps/web/vite.config.ts) 复用两个服务端处理函数。社区工坊用内存模拟 D1，重启服务后发布内容清空，不影响浏览器里的本地数据。

公开部署前请确认素材可分发，使用 `pnpm pick-assets --tier release --install "游戏安装目录" --source "重新解包目录"` 准备发布素材。`demo` 档通过构建检查不代表可以公开分发。

**纯静态托管**：只上传 `apps/web/dist` 不会部署上述接口。可以使用本地工坊和可直连的模型，但跨域公网模型请求和社区工坊需要另行提供对应接口。页面使用 Hash 路由（如 `#/menu`）。部署到子路径时，构建前将 `CP_BASE` 设为 `/仓库名/`（保留首尾斜杠）；社区接口跟随该前缀，代理仍请求站点根路径 `/api/proxy`。

**Cloudflare Pages**：从仓库根目录部署，让 Wrangler 同时加载 `functions/` 和根目录的 [wrangler.toml](wrangler.toml)。首次自建时，先核对 Pages 项目名（部署脚本指定 `cyberpunk`），将 `WORKSHOP_DB` 绑定到自己的 D1 数据库，并在目标库执行 [建表脚本](migrations/0001_workshop_hub.sql)。未绑定时社区接口返回 503，本地工坊仍可用。

```bash
npx wrangler login   # 首次登录
pnpm run deploy      # 构建并部署到 Pages，不推送 Git
```

如需同时推送 Git 和部署 Pages，可用 `pnpm run push` 或 Windows 下的 [publish.cmd](publish.cmd)。该脚本可能执行 `git add -A` 并提交全部改动，运行前请先检查工作区。
