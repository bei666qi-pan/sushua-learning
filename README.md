<p align="center">
  <img src="public/logo.png" width="72" height="72" alt="">
</p>

<h1 align="center">速刷学习</h1>

<p align="center">用自己的课件、题库和课堂录音，出题、练习、复习。</p>

<p align="center">
  <a href="public/demo.txt">查看示例题库</a> ·
  <a href="docs/self-hosting.md">自己部署</a> ·
  <a href="https://github.com/bei666qi-pan/sushua-learning/issues">反馈问题</a>
</p>

## 从一份资料开始

**手里有往年题？** 导入已有题库，按原题作答。练完回看错题，下次复习就从上次卡住的地方开始。[计算机基础示例题](public/demo.txt)

**手里有一份讲义？** 从课件提取文字，生成带解析的练习题。遇到拿不准的答案，回到引用的原文核对，再把想记牢的知识点做成闪卡。

**刚上完一堂课？** 在课程里保留录音，接入语音识别后整理转写与笔记。复习时可以围绕同一份资料继续追问。

## 运行速刷

学习端由 Web 和后台任务 Worker 组成。Web 提供学习界面，Worker 处理资料解析与生成任务。自部署需要 Node.js 24、PostgreSQL 17（含 pgvector）、Redis 和兼容 S3 的对象存储。

| 你想做什么 | 从这里开始 |
| --- | --- |
| 在本机完成第一次导入 | [安装、配置与启动](docs/self-hosting.md) |
| 用容器部署 Web 和 Worker | [容器运行](docs/self-hosting.md#容器运行) |
| 接入 AI、扫描识别、转写或邮件 | [可选服务配置](docs/self-hosting.md#可选服务) |
| 排查导入排队或解析失败 | [常见问题](docs/self-hosting.md#常见问题) |

启用 AI、OCR 或转写后，相应资料会发送给部署者配置的服务提供方。

## 参与开发

- **学习端**　页面与 API 位于 [src/app](src/app)，课程、练习与闪卡逻辑位于 [src/features](src/features)。
- **异步任务**　从[任务契约](packages/job-contracts)查看 Web 投递的数据，再到 [Worker 入口](apps/job-worker/src/index.ts)跟踪处理过程。
- **数据与测试**　数据库结构通过 [PostgreSQL 迁移](src/db/postgres/migrations)维护。安装依赖后，运行 `npm test` 执行回归测试。

反馈问题时，请附上复现步骤、文件格式、报错和预期结果。示例材料请使用可公开的内容，并移除日志中的凭据。[提交 Issue](https://github.com/bei666qi-pan/sushua-learning/issues)

## 许可证

速刷自有代码采用 **AGPL-3.0-only**。第三方软件、素材与开放题库沿用各自的许可证。[完整许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md) · [题库许可](public/open-question-banks/licenses)
