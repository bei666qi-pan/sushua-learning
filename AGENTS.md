# 速刷学习

Web 路由位于 src/app，领域逻辑位于 src/features。PostgreSQL 迁移位于 src/db/postgres/migrations。异步任务由 apps/job-worker 执行，Web 和 Worker 通过 packages/job-contracts 共享任务契约。公开仓库只使用示例配置。架构和启动入口变更时同步维护 README。
