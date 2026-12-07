# 自部署指南

[返回项目首页](../README.md) · [容器运行](#容器运行) · [可选服务](#可选服务) · [常见问题](#常见问题)

## 1. 准备服务与源码

准备 Node.js 24、npm、PostgreSQL 17（安装 pgvector）、Redis 和兼容 S3 的对象存储。提前创建专用数据库与存储桶。克隆仓库后，在仓库根目录执行后续命令。

```sh
git clone https://github.com/bei666qi-pan/sushua-learning.git
cd sushua-learning
npm ci
cp .env.example .env.local
```

## 2. 填写本机配置

编辑 `.env.local`。示例中的数据库、Redis 和对象存储地址指向本机；使用容器或托管服务时，请替换为各进程实际可达的地址。

| 配置 | 用途 |
| --- | --- |
| `APP_URL`、`BETTER_AUTH_URL` | 填同一个访问地址。沿用示例时，从浏览器打开 `http://127.0.0.1:3000`。 |
| `BETTER_AUTH_SECRET`、`GUEST_SESSION_SECRET` | 分别用于登录和游客会话。运行两次 `openssl rand -hex 32`，将两个不同的结果分别填入。 |
| `DATABASE_URL`、`DATABASE_DIRECT_URL`、`DATABASE_WORKER_URL` | 指向同一数据库。迁移脚本使用直连地址，主任务 Worker 也会读取 `DATABASE_URL`。 |
| `REDIS_URL`、`JOB_QUEUE_NAME` | Web 投递任务，Worker 消费任务，两端使用同一 Redis 和队列名。 |
| `STORAGE_DRIVER`、`S3_*` | 使用 `s3`，填写存储桶、区域、读写凭据和服务端点。浏览器也需要能访问用于上传的签名地址。 |
| `DATA_DIR` | 保存本地 SQLite 等运行数据。为服务账号提供可写目录，容器部署时挂载持久卷。 |

## 3. 迁移数据库并启动

**终端一 · Web**　以下命令使用 Node.js 24 读取环境文件，迁移成功后再启动开发服务器。

```sh
node --env-file=.env.local --import tsx scripts/migrate-postgres.ts
npm run dev
```

**终端二 · Worker**　在同一仓库根目录运行，保持两个进程在线。

```sh
NODE_ENV=development npm run worker:job
```

打开 [本机学习端](http://127.0.0.1:3000)，用[示例题库](../public/demo.txt)走一次「导入 → 查看题目 → 作答」。也可以访问 [Web 健康接口](http://127.0.0.1:3000/api/health) 查看版本与本地 SQLite 状态。异步处理是否可用，要看导入任务能否实际完成。

## 容器运行

Web 和 Worker 各有一个镜像，均从仓库根目录构建。Worker 镜像包含 FFmpeg、MarkItDown 及文档解析所需的 Python 依赖。本机直接运行 Worker 时，处理 PDF、Office 或音视频需要另外准备相应依赖，可参照 [Worker Dockerfile](../apps/job-worker/Dockerfile)。

```sh
docker build -t sushua-web .
docker build -f apps/job-worker/Dockerfile -t sushua-worker .
```

部署时注入生产环境配置，将 `NODE_ENV` 设为 `production`，两个应用地址设为实际 HTTPS 域名。先用 Worker 镜像运行一次 `node dist/job-worker/migrate.mjs`，再按各自的默认命令启动两个容器。Web 监听 3000 端口，Worker 通过 Redis 接收任务。

## 可选服务

| 功能 | 启用条件 |
| --- | --- |
| AI 出题、闪卡与答疑 | 配置 `AI_MODEL_ROUTING_JSON`，其中 `primary` 和 `fallback` 使用不同提供方，每项包含 `provider`、`baseUrl`、`model`。为选中的提供方设置 `MIMO_API_KEY`、`MINIMAX_API_KEY` 或 `VOLCANO_API_KEY`。允许的端点见[模型路由配置](../src/features/ai/model-routing-config.ts)。 |
| 扫描件 OCR | 在 Worker 配置 `BAIDU_OCR_API_KEY` 和 `BAIDU_OCR_SECRET_KEY`。 |
| 音频任务转写 | 在 Worker 设置 `WORKER_AUDIO_TRANSCRIPTION=true`。默认 MiMo 使用 `MIMO_ASR_API_KEY`，可用提供方和密钥规则见[语音识别配置](../src/features/ai/asr-config.ts)。 |
| 邮箱验证码 | SMTP 使用 `SMTP_URL` 和 `AUTH_EMAIL_FROM`。腾讯云 SES 所需的区域、模板等字段见[示例配置](../.env.example)。 |

## 常见问题

- **网页能打开，导入后一直排队。** 查看 Worker 启动日志，核对两端的数据库、Redis 地址和队列名。若出现 `missing_worker_config`，按错误中给出的变量名补齐配置并重启 Worker。
- **文本题库可用，PDF 或录音失败。** 先看任务失败在哪一步。文档转换检查 Python 与 MarkItDown，扫描识别检查 OCR 凭据，音视频检查 FFmpeg 和转写配置。
- **已经填写模型密钥，仍提示 `production_model_routing_required`。** 为生成任务补齐主备模型路由。若提示 `production_model_credentials_required`，核对路由涉及的每个提供方是否都有对应密钥。
