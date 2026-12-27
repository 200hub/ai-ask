-- 仅用于缺少此列的旧版自建 SQLite 库。停服备份后执行一次。
ALTER TABLE hai_iam_users ADD COLUMN local_password_pending INTEGER NOT NULL DEFAULT 0;
