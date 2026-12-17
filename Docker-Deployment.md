# Aster 部署与数据恢复

本方案面向单机、单工作区、免注册的应用生成演示。前端构建、Go、Python、LangChain、LangGraph 和 PostgreSQL 全部由 Docker 安装。宿主机保留现有的 AI 接口。无需在电脑上另装 Node、Go、Python 或数据库客户端。

## 一、准备环境

- macOS 使用已启动的 Docker Desktop。Linux 使用 Docker Engine、Docker Compose v2 及 Bash。Compose 需要支持 `up --wait`、`build.additional_contexts` 和 `dockerfile_inline`。
- 第一次使用 AI 时在页面设置中配置 OpenAI 或 DeepSeek。网页生成需要文本模型权限。
- 第一次构建需要访问 Docker 镜像仓库、npm、Go 模块代理与 PyPI。之后再次构建会复用缓存。
- 解压 `Aster-Source.zip`。以下命令均在解压后的 `aster` 目录执行。保留目录中的隐藏文件。

## 二、启动与验收

**Mac 快捷方式**　打开 Docker Desktop，双击 `启动Aster.command`。服务就绪后会打开浏览器，在页面设置中填写接口和密钥。如果解压工具没有保留执行权限，使用下面的终端方式。

```bash
cd aster
chmod +x asterctl 启动Aster.command
./asterctl config
./asterctl start
./asterctl status
```

启动器依次启动 PostgreSQL、Python Agent 和 Go 工作区，并等待各自的健康检查。AI 接口设置保存后即可使用。`start` 默认构建镜像并重建 Agent 和工作区容器，以便载入新版代码。数据卷保持不变。

前端、Go、Agent 和 PostgreSQL 各自从目录内的 `Dockerfile` 构建。Compose 用 `additional_contexts` 把前端构建产物交给 Go 镜像，`frontend` 的容器数量设为 `0`。网页入口仍由 `studio` 提供。更新工作区镜像可执行 `docker compose build studio`，该命令也会构建其前端依赖。

如果 Docker Hub 拉取前端的 Node 镜像失败，已安装 Node.js 和 npm 的电脑可运行 `./asterctl start --local-frontend`。启动器先在本机编译并测试前端，再将 `frontend/dist/index.html` 打包给 Studio。Go、Agent 和 PostgreSQL 镜像仍按原先的 Compose 配置构建，缺少缓存时仍需要拉取其基础镜像。

在服务器上用 `docker load` 导入 `aster-postgres:17-local`、`aster-agent:local` 和 `aster-studio:local` 后，运行 `./asterctl start --no-build`，直接用已导入的镜像启动。也可以先在当前终端运行 `export ASTER_NO_BUILD=1`，再执行 `./asterctl start`。

1. 打开 [http://127.0.0.1:4321/](http://127.0.0.1:4321/)。访问 [健康检查](http://127.0.0.1:4321/healthz) 应收到 `{"ok":true}`，这只代表 Go 能连接 PostgreSQL。
2. 在「设置」选择 OpenAI / ChatGPT API 或 DeepSeek，填写各自的 API 密钥。OpenAI 可修改 API 地址，DeepSeek 使用 `https://api.deepseek.com`。点击「读取模型」或手动填写文本模型，测试连接后保存。
3. 也可执行 `./asterctl probe`，通过当前服务向文本模型发送短请求。成功时显示实际模型名、协议和智能体引擎。该操作可能产生模型用量。
4. 输入「做一个有标题、截止日期和完成勾选的待办清单」。看到生成进度后刷新页面，核对原需求和进度是否恢复。生成后添加两条记录，再输入「增加只显示未完成任务的筛选」，核对旧记录及历史版本。
5. 执行 `./asterctl stop` 后再次 `./asterctl start`，重新打开同一项目。核对记录、对话和版本仍在。

**自动集成测试**　运行 `./asterctl test`。临时 Compose 项目分别启动 PostgreSQL、Python Agent 和 Go 测试容器。Go 测试容器通过 `http://agent:4322` 调用 Agent，以固定的模型响应验证流式传输、并发冲突、网页文件与元数据迁移、导入回滚及数据库重连。测试结束后清理该测试项目的容器和卷。实际模型是否可用由「测试连接」检查。

从首页「精选模板」或「模板库」打开模板时，右侧直接显示可交互的原版，左侧等待输入。页首的「开始生成」仍按用户输入从零生成。模板会存到「我的项目」，发送第一条修改需求后才会调用 AI。

## 三、服务和数据在哪里

| 组件 | 容器与连接方式 | 责任 |
| --- | --- | --- |
| 网页 | `studio` 内的 Go 服务，宿主机 `127.0.0.1:4321` | React 静态资源和同源接口 |
| Go + Gin | `studio` | 校验网页请求，调用 Python Agent，实时转发进度，保存成功版本与预览数据 |
| Python Agent | `agent:4322`，仅 Docker 内部访问 | Uvicorn 运行 FastAPI 接口。FastAPI 在服务进程内异步执行 LangGraph 任务，并将会话写入 PostgreSQL checkpoint |
| PostgreSQL 17 | 容器内 `db:5432`，本机 DBX 用 `127.0.0.1:5433` | 独立数据库 `aster`，应用账号 `aster_app`，schema `aster` |
| AI 网关 | Agent 连接页面配置的服务 | 支持 OpenAI 兼容地址、宿主机 62214 网关和 DeepSeek |

Go 向 FastAPI 的 `http://agent:4322/v1/tasks` 发送 JSON 请求，Agent 返回 `application/x-ndjson` 进度与结果。Go 将页面配置的模型密钥加密保存在 PostgreSQL，并在执行时通过内部接口交给 Agent。页面只显示配置状态。Go 取消内部请求时，Agent 会取消对应的工作流及进行中的模型请求。Compose 自动配置内部调用，两边从工作区数据库密码派生服务认证凭据。平台保存成功版本时会一起保存任务时间线。

浏览器通过 `POST /api/agent/jobs` 提交对话任务，随后轮询 `GET /api/agent/jobs/:id`。取消通过 `POST /api/agent/jobs/:id/cancel` 发出。浏览器刷新或关闭时，Go 与 Agent 间的执行请求会继续运行。

常规生成和修改各发起一次文本请求，校验未通过时最多再请求一次修正。接口失败时保留原项目和预览记录。页面显示实际处理阶段和等待时间，生成可以随时停止。

| 存储 | 内容 |
| --- | --- |
| `aster.projects` | 项目名称、封面、更新时间、版本号 |
| `aster.versions` | 每次成功生成的需求、回复、模型信息、任务时间线和网页版本编号 |
| `site_sources` 命名卷 | Agent 在 `/var/lib/aster/sources/<projectId>/<sourceId>/` 保存 `index.html`、CSS 和 JavaScript；Studio 共享该卷以预览、复制和导出，数据库容器只读挂载用于备份 |
| `aster.agent_jobs` | 对话任务的需求、状态、进度和错误，用于页面刷新后恢复 |
| `aster.preview_data` | 每个项目独立的 JSONB 数据和修订号 |
| `aster.settings` | 工作区 AI 地址、模型、协议、加密密钥和首页草稿 |
| `aster.checkpoints`、`checkpoint_blobs`、`checkpoint_writes` | LangGraph 会话及恢复状态。按项目 ID 存放需求、回复和失败记录 |
| `pgdata` 命名卷 | PostgreSQL 数据目录与数据库管理员密码文件 |
| `pgapp` 命名卷 | 自动生成的应用角色密码，由工作区和 Agent 容器只读挂载 |
| `backups/` | 在宿主机执行备份后生成的 PostgreSQL 逻辑备份 |

首次启动时数据库容器生成两份随机密码并创建普通应用角色。Go 通过事务和数据库锁初始化表结构。PostgreSQL 的宿主机端口仅绑定 `127.0.0.1:5433`。应用和 Agent 通过工作区专属数据库角色连接。

要核对数据库中的行数，可在项目目录执行以下只读查询。

```bash
docker compose exec -T -u postgres db psql -X -U postgres -d aster -c \
  'SELECT (SELECT count(*) FROM aster.projects) AS projects,
          (SELECT count(*) FROM aster.versions) AS versions,
          (SELECT count(*) FROM aster.preview_data) AS preview_states;'
```

首次执行 AI 对话时，Agent 会在现有 `aster` schema 建立 checkpoint 表。升级启动时，Go 会把旧版本的 HTML 迁移到文件卷，成功写入文件后从 PostgreSQL 的版本字段中移除旧 HTML。日常数据库备份会一并包含这些表。可以在保存过一轮对话后核对每个会话的 checkpoint 数量。

```bash
docker compose exec -T -u postgres db psql -X -U postgres -d aster -c \
  'SELECT thread_id, count(*) FROM aster.checkpoints GROUP BY thread_id;'
```

返回首页、刷新或关闭标签页时，任务继续在后台执行。重新打开对应对话可以查看进度、结果、失败或取消记录。通过「停止生成」可以显式取消。Go 服务重启后，排队中的任务继续执行，已开始且被中断的任务显示失败并可重新提交。

## 四、配置和命令

默认无需 `.env`。如要修改宿主端口或默认模型，复制 `.env.example` 为 `.env`，按需修改，随后运行 `./asterctl start`。页面已保存的模型优先于环境默认值。

| 配置项 | 默认值和用法 |
| --- | --- |
| `ASTER_AGENT_URL` | Go 在 Compose 中使用 `http://agent:4322` |
| `ASTER_CHAT_MODEL` | 空。按网关的 `/models` 结果选择文本模型 |
| `OPENAI_IMAGE_MODEL` | 空。优先从网关选择图片模型。配图功能需要支持返回 `b64_json` |
| `ASTER_PORT` | `4321`。更换后以启动器输出的地址为准 |
| `COMPOSE_PROJECT_NAME` | 默认 `aster`。不同项目名对应不同数据卷，升级时请沿用原名 |

| 操作 | 命令 |
| --- | --- |
| 查看状态 | `./asterctl status` |
| 查看最近的工作区日志 | `./asterctl logs studio` |
| 查看最近的 Agent 日志 | `./asterctl logs agent` |
| 查看最近的数据库日志 | `./asterctl logs db` |
| 真实文本模型自检 | `./asterctl probe` |
| 停止并保留数据 | `./asterctl stop` |
| 重建并启动 | `./asterctl start` |
| 导出数据库 | `./asterctl backup` |
| 恢复可信备份 | `./asterctl restore backups/实际文件名.tar` |

在 macOS 也可直接通过 Compose 启动。

```bash
docker compose up -d --build --wait
docker compose ps
```

Linux 启动器自动追加 `compose.linux.yaml`。直接使用 Compose 时执行下面的命令。

```bash
docker compose -f compose.yaml -f compose.linux.yaml up -d --build --wait
```

Linux 的 `host-gateway` 提供宿主机地址映射。若网关只监听回环地址，桥接容器可能仍无法访问它。可将宿主机网关配置为同时接受来自 Docker 网桥的连接，并限制来源。不要将 AI 网关、数据库或免登录工作区发布到公网。

## 五、备份、恢复和升级

### 日常备份

```bash
./asterctl backup
```

备份保存在 `backups/aster-日期-时间-进程号.tar`，同时包含数据库归档 `database.dump` 和会话网页归档 `sources.tar`。创建备份期间，新增和删除网页文件的操作会等备份完成。旧版带有 HTML 的 `.dump` 可以直接恢复，新版需要完整 `.tar`。备份可能包含客户记录、需求、源代码和 AI 密钥的加密记录。恢复到使用不同数据库角色密码的工作区后，需要在页面重新填写 API 密钥。

### 恢复或迁移到另一台机器

1. 准备同版本的项目。将可信的 `.tar` 或旧版 `.dump` 文件放入 `backups/`，执行 `./asterctl start` 完成初始化。
2. 最稳妥的方式是先在独立项目名和空闲端口上恢复。如果原数据库正在占用 `5433`，先在演练配置中把 DBX 映射改为空闲端口。下面的命令在同一个终端中执行，文件名换成实际备份名。

```bash
export COMPOSE_PROJECT_NAME=aster-rehearsal
export ASTER_PORT=4322
./asterctl start
./asterctl restore backups/实际文件名.tar
./asterctl status
```

3. 打开 [http://127.0.0.1:4322/](http://127.0.0.1:4322/)，核对项目、版本和预览记录。关闭演练环境后执行以下命令回到默认工作区。

```bash
./asterctl stop
unset COMPOSE_PROJECT_NAME ASTER_PORT
```

4. 需要恢复原工作区时，在原项目配置下执行 `./asterctl restore backups/实际文件名.tar`。它会替换目标工作区的内容。脚本先检查归档，再停止 Go 和 Agent 写入，给现状做一次备份，再导入网页文件并在单个事务中恢复数据库。失败时数据库事务回滚，修正问题后用 `./asterctl start` 启动。

### 升级或回退

升级前执行 `./asterctl backup`，保留旧版源码、原项目名和非敏感配置。使用新版源码运行 `./asterctl start`。如需回退，换回原版项目，使用相同 Compose 项目名重建。表结构不兼容时，可在单独工作区恢复升级前的备份并验证。跨 PostgreSQL 大版本迁移请使用逻辑备份，并在新版本的空卷上恢复。

**不要在日常工作区执行带 `-v` 的 Compose 删除命令。** `pgdata` 存放数据库，`site_sources` 存放网页源码，`pgapp` 存放应用账号密码。搬迁时使用包含数据库和网页文件的完整备份。

## 六、旧版 HTML 项目备份

在原浏览器、原文件路径打开 `Aster.html`。如果那里存有旧版记录，点击「导出旧项目」将 `Aster-backup.json` 保存留档。工作区数据库备份的恢复方式见上一节。

## 七、常见问题

| 现象 | 检查方式 |
| --- | --- |
| 双击 HTML 只有连接指引 | 正常。请用启动器或 Compose 启动，进入工作区地址 |
| 无法连接 Docker | 打开 Docker Desktop，确认当前终端可执行 `docker info` |
| 构建停在依赖下载 | 检查 Docker 的网络、代理、镜像仓库和依赖源，再次执行 `./asterctl start` |
| 4321 端口被占用 | 在 `.env` 设 `ASTER_PORT=4322`，重新启动 |
| 数据库不健康 | 查看 `./asterctl logs db`，核对原来的两个卷和项目名，避免删除任何卷 |
| 无法连接 Python Agent | 用 `./asterctl status` 查看 Agent 是否健康，再检查 `./asterctl logs agent` |
| Go 和 Agent 健康检查通过但无法生成 | 用 `./asterctl probe` 排查模型网关，核对端口、密钥、模型名、文本权限和协议 |
| 401 或 403 | 检查模型权限，在页面设置中更新密钥并重新测试 |
| HTTP 429 | AI 网关拒绝了本次请求。按提示等待后重试。持续出现时，查看该网关的模型额度或限流状态。已保存的项目不会被覆盖 |
| 404 或不提供模型列表 | 直接填写文本模型名，并测试 Responses 或 Chat Completions |
| 预览提示保存冲突 | 先保留当前未保存的输入，再刷新读取较新的数据。尽量在一个标签页编辑同一个项目 |

该演示没有账号权限隔离。同一台机器上能访问该端口的人共享项目和 API 用量。生成页面运行在浏览器沙箱中，预览保存通过 Go 转发到数据库。导出的 HTML 会在独立浏览器环境执行，请先审阅代码再分享。

### 官方参考

- [PostgreSQL 官方镜像](https://hub.docker.com/_/postgres)
- [Docker Compose 密钥](https://docs.docker.com/reference/compose-file/secrets/)
- [Docker Desktop 宿主机网络](https://docs.docker.com/desktop/features/networking/networking-how-tos/)
- [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) 和 [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)
