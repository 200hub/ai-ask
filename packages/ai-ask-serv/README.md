# ai-ask-serv

AI Ask 的可选 Hai Serv 自建服务。它提供标准 IAM 账号、便签、平台配置同步和可选邮件密码重置接口。客户端发布版的 Supabase 项目使用 [同步迁移 SQL](migrations/supabase-sync.sql)。

## 结构与生命周期

- `src/index.ts`：读取已初始化的 Core / Serv 配置并启动 HTTP 监听。
- `src/app-server.ts`：组合共享 contract、IAM、业务 procedures 与框架安全/CORS 策略。
- `src/server/runtime.ts`：通过 `core.module.createRuntime` 按顺序初始化配置、Reldb、Cache、Crypto、可选 Reach、IAM、便签表及平台配置表，失败时反序回滚，关闭由同一编排负责。
- `src/server/procedures/`：认证守卫与便签 procedure 装配。`notes-service.ts` 处理便签领域读写。
- `config/`：`_core.yml`、`_db.yml`、`_cache.yml`、`_iam.yml`、`_serv.yml`、`_reach.yml`，直接复用 Hai 公开 Schema。
- `messages/`：密码重置页及便签服务错误的中英日韩文本。

应用名称、版本、环境和日志来自 `_core.yml`。每次启动都检查本次必需配置文件的加载结果；配置读取失败时停止启动，重启不会沿用 Core 保留的旧缓存。数据库及凭据规则由 Hai 模块管理；不再使用独立 `readServerConfig`、`AI_ASK_SYNC_*` 变量或 `tsx` 源码启动。

## 构建和运行

从工程根执行：

```powershell
pnpm --filter ai-ask-contract build
pnpm --filter ai-ask-serv build
pnpm --filter ai-ask-serv dev
```

`dev` 先用 tsup 构建，再经根 `scripts/run-node.mjs` 按 `dev` 模式加载环境后运行 `dist/index.js`。`dev:test` / `start:test` 读取 test 文件；`start` / `start:prod` 运行已构建产物并读取 prod 文件。服务运行目录必须为本包根目录，以便读取 `./config` 和相对数据路径。

默认开发监听 `127.0.0.1:1422`，API 前缀 `/api/v1`，健康检查 `/health`。桌面便签设置填完整 API 地址，例如 `http://127.0.0.1:1422/api/v1`。跨设备使用需部署浏览器与桌面可访问的 HTTPS 服务；桌面安装包不包含自动运行的服务进程。

## 配置

完整字段、类型、默认值及约束见 [包级环境示例](.env.example)。实际环境文件在工程根：`.env` 为公共基础，`.env.dev` / `.env.test` / `.env.prod` 为公开模式覆盖，`.env.local` 和 `.env.<mode>.local` 为不提交的私有配置。优先级为进程、模式私有、共享私有、模式公共、公共基础、YAML。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `HAI_DB_DATABASE` | `./data/ai-ask.sqlite` | SQLite 数据库；相对本包工作目录 |
| `HAI_CACHE_TYPE` | 开发为 `memory` | 生产环境须使用 `redis` 并配置实际连接 |
| `HAI_SERV_SERVER_HOST` / `HAI_SERV_SERVER_PORT` | `127.0.0.1` / `1422` | HTTP 监听 |
| `HAI_SERV_CORS_ORIGIN` | 本机开发网页来源 | 逗号分隔字符串，非 JSON 数组 |
| `HAI_SERV_CORS_NATIVEORIGINS` | Tauri 本机来源 | 原生来源白名单 |
| `HAI_IAM_PASSWORDRESET_ENABLED` | `false` | 启用后初始化 Reach SMTP |
| `HAI_IAM_PASSWORDRESET_RESETURL` | 本机 `/reset-password` 地址 | 邮件中浏览器可访问的重置页绝对地址 |
| `HAI_REACH_PROVIDERS_0_*` | 见示例 | SMTP 主机、端口、TLS、账号、密码与发件人 |

Core 的 `env` 接受 `development` / `production` / `test` / `staging`；`dev` / `prod` 是环境文件模式名，不是 Core env 的合法值。默认开发可用本机内存缓存。生产启动受框架共享状态守卫保护，必须提供真实 Redis；未配置时启动失败，不降级到内存。便签业务支持 SQLite 与 PostgreSQL，MySQL 在初始化阶段明确拒绝。生产 Redis 还承担 IAM 登录失败计次和访问控制缓存，应启用可靠持久化并使用 `noeviction`。

便签表的时间戳使用 BIGINT，以支持 PostgreSQL 毫秒时间。HTTP bearer 认证的生产连接需由部署入口提供 TLS。当前客户端走该连接，`_serv.yml` 显式设为 `transport: false`。

## 协议与同步规则

客户端使用 `apiClient.create(syncContract)`；契约仅从 `ai-ask-contract` 的已构建根入口导入，并先检查每次 `HaiResult.success`。

- `iam.auth.register/login/currentUser/logout/refresh`：标准 Hai IAM 流程，桌面终端类型为 `desktop`，Android 为 `app`。
- `notes.list({})`：返回当前账号全部便签与删除墓碑。
- `notes.reconcile({ notes })` 每批最多 100 条，每条必须携带 `expected_updated_at`。服务端按当前会话确定归属，忽略输入的 `user_id`。整批通过 Hai `reldb.tx.wrapResult` 执行，写入或回复校验出错时整批回滚。
- `platforms.reconcile({ changes })` 每条变更必须携带 `expectedUpdatedAt`。服务端校验会话后写入最多 100 条平台配置变更，再返回账号的平台配置。空数组只读取。按平台比较版本，自定义平台删除后保留墓碑。服务启动时创建 `ai_ask_platform_configs`，按账号和平台 ID 隔离记录。内置平台同步用户开关和排序，自定义平台同步其配置字段。

新建传入预期版本 `null`。更新和删除要求预期版本等于当前版本，且新版本严格递增。例如，手机读到版本 100 后，电脑已写到 105，手机仍按 100 提交 110 时服务会跳过这条写入并返回含 105 的账号快照。手机重新合并后再按 105 提交。删除时间可早于版本时间。墓碑永久保留，旧设备即使携带更大时间戳也不能复活相同 ID。窗口位置与尺寸仅保存在设备本地，云端 `bounds` 只收 `visible/kind`。

读出的持久化行再次使用共享 schema 校验，并核对账号和便签 ID；损坏或身份不一致时返回失败，由 Serv 生成关联追踪编号。服务不会静默丢弃损坏行或改写原数据，日志只记录错误类型和字段路径，不包含便签正文或 JSON 解析错误中的原文片段。

IAM 处理密码策略、登录失败锁定、会话和令牌刷新，不创建默认管理员账号。默认密码至少 8 位并包含大小写字母和数字。重置页的长度约束直接使用 IAM 已生效的密码策略，表单按实际流量限制为 4 KiB，超限会中止读取。启用 SMTP 后，重置邮件提供一次性链接，浏览器表单提交后由 IAM 校验、限时和单次消费，并撤销旧会话。未启用邮件时标准 API 明确返回不可用，不把日志输出当作邮件送达。

## IAM 与邮件

IAM HTTP 路由由 `serv.createIamProcedures({ iam })` 装配。标准 `users.update` 通过 `iam.user.updateUserWithRoles` 原子更新资料与角色，继续检查 `iam.users.write` 权限和 `iam.users.update` 敏感操作凭据。

IAM 管理二次认证和密码重置的一次性凭据。密码重置邮件由 IAM 通过 Reach 立即发送。连接数据库时，Reach 只在敏感投递历史中保存投递元数据，收件人、主题、正文和重置令牌均不落入历史。测试覆盖敏感操作凭据单次消费、错误用途保留、角色失败时资料回滚，以及重置表单并发提交只有一次成功。

## 数据库与缓存

开发和测试使用 SQLite 与内存缓存，生产使用 PostgreSQL 与 Redis。PostgreSQL 连接池默认最多允许 1000 个请求排队，单条语句执行超时为 60 秒，等锁超时为 10 秒。

启动时，若 PostgreSQL 暂时拒绝连接、连接被重置或尚未就绪（`ECONNREFUSED`、`ECONNRESET`、`57P03`），服务会在连接资源清理完成后等待 500 毫秒，再连接一次。第二次失败时启动失败。配置、认证、资源清理失败不重试。临时 DNS 错误仍由框架处理。此逻辑仅在业务模块启动前运行，不重放便签写入。

<a id="iam-rc1"></a>

### 从 Hai beta.42 升级自建 IAM

仅适用于自建服务。空库由框架建表。Supabase 和本机便签文件无需处理。自建服务默认使用密码登录，原来的 `login.ldap: false` 已由空的 `externalProviders` 取代。桌面和 Android 收到待绑定结果时会提示联系管理员，保持未登录状态。

旧版账号表缺少 `local_password_pending` 时，服务会在 IAM 初始化时报错 `hai:reldb:020`。服务启动不会自动补列。保留旧账号时按以下顺序操作。

1. 停止所有旧服务和写入任务，备份数据库与匹配的 Redis 状态。SQLite 使用完整备份，包含尚未写回主文件的 WAL 数据。先在副本上演练。若启用了休眠扫描，确认历史账号时间已按 UTC 解释或完成时区转换。
2. SQLite 用 `PRAGMA table_info(hai_iam_users);` 检查列名。PostgreSQL 在应用所用 schema 中用 `\d hai_iam_users` 检查。仅在表已存在且缺列时，执行对应的 [SQLite 脚本](migrations/iam-rc1.sqlite.sql) 或 [PostgreSQL 脚本](migrations/iam-rc1.postgresql.sql)。SQLite 脚本只运行一次。原密码账号的新增字段默认为假，原密码继续有效。
3. 启动新版服务，让 IAM 创建管理状态、外部身份和认证提供方表。确认 `/health`、`/ready` 返回 200，用原账号登录，核对便签、平台配置和同步写入后再恢复流量。不要同时运行新旧节点。
4. 若需回退，先停写并保留升级后新增的数据供核对，再恢复同一时点的数据库及缓存备份、旧代码、配置与锁文件，执行 `pnpm install --frozen-lockfile` 和 `pnpm build` 后启动旧服务。恢复备份不会自动包含升级后的写入。

### 生产首次启动

启动服务前，为每个使用的 Redis 命名空间建立 IAM 读缓存标记。准备私有文件 `private-cache.json`，填入服务实际使用的 Redis Cache 配置。Redis 主库、逻辑库以及 `keyPrefix` 必须与服务一致，`keyPrefix` 对应服务的 `HAI_CACHE_KEYPREFIX`。从工程根运行预检。

```sh
node ./node_modules/@h-ai/iam/dist/read-cache-maintenance.js --cache private-cache.json
```

新命名空间的预检返回 `epoch: "missing"`。确认服务尚未启动且没有并发写入，再运行初始化。

```sh
node ./node_modules/@h-ai/iam/dist/read-cache-maintenance.js --cache private-cache.json --apply --expect-epoch missing --writers-drained
```

确认返回 `success: true`、新 `epoch` 和 `writers: 0` 后启动服务。标记缺失或无效时，IAM 读取回源数据库，受保护的写入会失败。恢复已有标记时，先停止相关写入口与后台任务，在数据库主库确认事务均已结束，再以预检返回的代次执行维护。参见 [Hai IAM 读缓存恢复说明](https://github.com/hai-series/hai-framework/blob/v1.0.0-rc.2/docs/usage/data/iam.md#iam-read-cache-recovery)。

## 验证

`pnpm --filter ai-ask-serv typecheck`、`lint`、`build`、`test` 分别检查类型、风格、可运行 ESM 产物和真实 HTTP / SQLite / SMTP 行为。测试使用临时数据库、本地 HTTP 与 SMTP 协议夹具，覆盖用户隔离、版本比较、墓碑、批量写入与回复校验失败回滚、服务重启、配置加载失败、持久化数据校验、日志正文保护、标准认证、IAM 资料与角色原子更新和一次性密码重置。它们不证明真实外部 SMTP、线上部署或多副本环境已经通过。可选生产专项由显式 `HAI_TEST_POSTGRES_URL` 与 `HAI_TEST_REDIS_URL` 启用，仅接受名为 `ai_ask_test` 的隔离 PostgreSQL 测试库；未配置时跳过。该专项使用真实生产守卫、PostgreSQL 和 Redis，验证认证、版本更新、墓碑、事务失败回滚及运行时重启持久化，最后仅清理本用例注册的账号和便签，不清空共享表。
