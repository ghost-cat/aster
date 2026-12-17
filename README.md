# Aster 应用工坊

用中文描述一个小应用，查看智能体的生成进度，直接在网页中试用，再对话修改。适合单人、本机、免注册演示。生成目标为以 `index.html` 为入口、CSS 和 JavaScript 分文件的静态项目。可在「代码」中按目录查看文件，也可下载源码 ZIP。

## 快速使用

1. 打开 Docker Desktop。
2. 在 macOS 双击本目录的 `启动Aster.command`，或在本目录执行 `bash ./asterctl start`。首次启动会拉取镜像、安装依赖、初始化 PostgreSQL。
3. 打开 [Aster](http://127.0.0.1:4321/)，到「设置」选择 OpenAI / ChatGPT API 或 DeepSeek。填写 API 密钥后测试连接并保存。OpenAI 支持自定义 API 基址，包括宿主机原有的 `http://localhost:62214/v1`。
4. 试着输入「做一个样品跟进表，可新增客户、样品编号、寄出日期和状态，支持按状态筛选」。在预览中新建记录，再输入「增加只看待寄出的筛选」，刷新核对预览、记录和对话。

部署、恢复、升级与 Linux 网络见 [Docker-Deployment.md](Docker-Deployment.md)。只需 Docker 及 Compose，项目依赖在镜像内安装。密钥由运行者提供，源码包不附带真实密钥。

## 代码与进程

| 目录 | 作用 |
| --- | --- |
| `frontend/` | React、esbuild。需求输入、真实进度、模板、项目库、代码查看、移动与桌面预览、导出 |
| `backend/` | Go + Gin HTTP 服务。校验请求、调用内部 Agent API、转发进度，并保存版本和预览数据 |
| `agent/` | 由 Uvicorn 运行的独立 FastAPI 服务。LangChain Core 处理提示和网关调用，LangGraph 管理会话 checkpoint，并编排生成、校验及一次定向修正 |
| `db/` | 基于 PostgreSQL 17 的镜像。初始化独立应用角色及 `aster` schema，管理密码卷和健康检查 |

四个模块各有自己的 `Dockerfile`。Compose 先构建 `frontend/` 的静态文件，再将构建产物复制到 `backend/` 的 `studio` 镜像。

Go 提供网页和同源 API，并通过 `ASTER_AGENT_URL` 调用独立的 Python Agent。对话提交后，Go 将任务入库并立即返回任务 ID，浏览器轮询数据库中的进度。Agent 把完整项目目录写入 `site_sources` 卷，在容器中位于 `/var/lib/aster/sources/<projectId>/<sourceId>/`。Go 确认任务和基准一致后发布新源文件，并更新 PostgreSQL 中的元数据。下一轮 Agent 按已发布的源码编号读取目录，模型可返回部分文件的改动。预览在内存拼装，并在浏览器沙箱中运行。早期单文件项目仍可打开，首次成功修改后使用多文件存储。

OpenAI 的自动模式从 `/models` 选择文本模型，优先使用 `/responses`，协议不受支持时尝试 `/chat/completions`。DeepSeek 使用 Chat Completions。配图使用已保存的 OpenAI 兼容接口。模板首次打开就保存独立的 HTML、CSS 和 JavaScript 文件，同时在右侧显示预览。旧版单文件项目的代码查看和 ZIP 导出也提供拆分后的文件。

## 存储与接口

| 路由 | 功能 |
| --- | --- |
| `GET /healthz` | 检查 Go 与 PostgreSQL 连通性 |
| `GET /api/workspace` | 读取项目、版本、预览数据、设置和待处理或未完成的最新对话任务 |
| `POST /api/agent/jobs` | 提交生成或修改需求，返回 `202` 和任务状态 |
| `GET /api/agent/jobs/:id` | 查询状态和处理步骤，成功时返回保存后的项目 |
| `POST /api/agent/jobs/:id/cancel` | 取消排队中或正在执行的任务 |
| `GET /api/projects/:id/files` | 查询当前项目的目录树 |
| `GET /api/projects/:id/file?path=styles/main.css` | 查询单个 UTF-8 源文件 |
| `POST /api/projects/:id/file` | 按当前项目与源码版本保存单个文件，并发布新版本 |
| `GET /api/projects/:id/archive` | 下载实际目录结构的 ZIP |
| `POST /api/agent` | `optimize`、`probe`、`models`、`image`，返回 NDJSON 事件 |
| `POST /api/projects` | 改名、复制、删除和更换配图 |
| `POST /api/preview` | 按项目和数据版本号保存预览中的记录 |
| `POST /api/settings`、`/api/draft` | 保存 AI 接口设置和首页草稿 |
| Agent `GET /healthz` | 返回 Agent 服务状态及模型密钥是否已载入 |
| Agent `POST /v1/tasks` | 接收 Go 的内部任务，使用服务认证并返回 NDJSON |
| Agent `GET /v1/projects/:id/versions/:sourceId/files` | 返回入口 `entry` 和递归 `tree`，使用与任务接口相同的服务认证 |
| Agent `GET /v1/projects/:id/versions/:sourceId/file?path=…` | 返回 `path` 和 `content`，使用服务认证 |

生成器支持最多 256 个文本源文件，整个项目限定 1.2 MB。入口为 `index.html`，HTML 引用本地 CSS 和普通 JavaScript，图片可使用内联数据 URL。生成站点使用原生浏览器能力，无需 npm 构建。

Agent 的主图在 `agent/worker.py`，由 FastAPI 导入并执行。准备节点读取任务并选择文本模型。生成节点输出代码，校验节点根据结果决定直接完成或修复一次。优化需求、配图、测试连接和列模型各有独立节点。持久会话按项目编号写入 PostgreSQL checkpointer，每个节点的 checkpoint 会在下一节点运行前提交。取消任务后，已写入的需求仍可恢复。历史版本中的对话会在旧项目首次使用 checkpoint 时纳入会话。后续生成会参考最近成功的对话和最新源码。

返回首页、刷新或关闭标签页时，生成继续在后台运行。重新打开对话会恢复已保存的请求、进度和结果。点击「停止生成」会取消任务并保留已有进度。成功版本和任务完成状态在同一个数据库事务中保存。Go 服务重启后会继续处理排队任务，已中断的执行任务会显示失败，可以重新提交。

打开模板时创建一个独立项目。之后仅在生成成功时追加新版本，提交前再次检查版本号。预览写入单独检查数据修订号，冲突显示提示。删除项目会删除版本、网页文件和预览记录。

前端在隔离的 iframe 中为 `localStorage.getItem/setItem` 提供兼容层，变更经校验后发送给 Go 写入 PostgreSQL。单项目预览数据上限为 5 MiB，刷新前请等待「已保存到数据库」。导出独立 HTML 后的操作仅保存在打开它的浏览器中，不自动同步。只有明确选择包含当前数据时才把数据快照写进导出文件。

## 验证

- `./asterctl config` 检查配置。
- `./asterctl test` 在临时 Compose 项目中构建前端，由 Go 测试容器通过 HTTP 调用独立的 Python Agent，并用固定模型响应验证 LangGraph 与 PostgreSQL 流程。
- `./asterctl probe` 向已启动工作区的真实文本模型发送一次小请求，可核对模型、协议和智能体框架。

不要直接用 `frontend/dist/index.html` 启动工作区。文件模式提供启动指引和旧数据导出入口。旧版项目的迁移流程见部署文档。
