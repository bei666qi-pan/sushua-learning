# 速刷学习

把课件、文档和课堂录音整理成可溯源的练习题、闪卡与复习笔记。这个仓库包含学习端 Web 应用、异步任务 Worker、数据库迁移与文档处理代码。

## 自部署

使用 Node.js 24 和 npm。准备 PostgreSQL 17（安装 pgvector 扩展）、Redis 和兼容 S3 的对象存储，创建专用数据库及存储桶。复制配置示例并填写自己的连接信息。

```sh
npm ci
cp .env.example .env.local
```

设置 APP_URL 和 BETTER_AUTH_URL 为自己的访问地址。为 BETTER_AUTH_SECRET 和 GUEST_SESSION_SECRET 分别生成随机值，例如运行两次 `openssl rand -hex 32`。DATABASE_DIRECT_URL 使用有迁移权限的连接。Web 与 Worker 需访问同一个数据库、Redis 和存储桶。

在本机使用示例环境启动（以下命令需要支持 POSIX 语法的 shell）。

```sh
set -a
. ./.env.local
set +a
npm run db:migrate
npm run dev
```

在另一个终端加载相同环境后运行 `npm run worker:job`。打开 http://localhost:3000 。AI 生成、OCR、转写和邮件登录各需配置相应服务。Web 与 Worker 镜像分别使用根目录和 apps/job-worker 下的 Dockerfile，二者均从仓库根目录构建。测试可运行 `npm test`。

## 源码许可

项目自有代码使用 GNU Affero General Public License version 3 only（AGPL-3.0-only），全文见 [LICENSE](LICENSE)。第三方代码、素材和开放题库保留各自的许可及署名，详见 [第三方声明](THIRD_PARTY_NOTICES.md) 与对应目录。
