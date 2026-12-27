-- 仅用于旧版自建 PostgreSQL 库，在服务使用的 schema 下执行。原密码账号无需首次设密。
ALTER TABLE hai_iam_users ADD COLUMN IF NOT EXISTS local_password_pending BOOLEAN NOT NULL DEFAULT FALSE;
