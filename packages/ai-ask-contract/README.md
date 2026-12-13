# ai-ask-contract

桌面端、Android 与 Hai Serv 共用的纯 TypeScript API 契约。包根入口导出 `syncContract`、`notesContract`、`noteRowSchema`、`SyncedNoteRow` 和容量约束；不依赖服务端源码、数据库、Tauri 或 DOM。

`notes.reconcile` 使用 `GuardedNoteWrite.expected_updated_at`，`platforms.reconcile` 使用 `GuardedPlatformWrite.expectedUpdatedAt`。新建记录传 `null`，更新和删除必须传已读取的版本。所有消费者从 `ai-ask-contract` 导入已构建的 `dist/index.js` 和类型声明。

从工程根运行 `pnpm --filter ai-ask-contract build`，再构建桌面端、Android 和服务端。`typecheck`、`lint`、`test` 分别验证类型、风格和契约边界。构建输出 ESM、声明与 sourcemap，不把源码入口当作发布产物。

本包没有独立运行配置或数据库表。协议与数据行为见 [服务说明](../ai-ask-serv/README.md)。

Hai beta.38 的 IAM HTTP 路径及输入输出定义来自 `@h-ai/api-contract`。便签契约与服务端事务独立，IAM 资料和角色原子更新由标准 Serv procedure 实现。
