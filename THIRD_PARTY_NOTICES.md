# Third-party notices

## Open question data

- Belebele and FLORES-200 contributors; Wikimedia contributors: CC BY-SA 4.0. The selected reading questions retain links to the original passages. Adapted data and the full license are in `public/open-question-banks/`.
- GSM8K, Copyright © 2021 OpenAI: MIT. Selected math questions and the full license are in `public/open-question-banks/`.

## notebooklm-py formatting code (adapted, not installed)

Copyright (c) 2026 Teng Lin. MIT license: `notices/notebooklm-py-LICENSE.txt`.
`src/features/artifacts/study-formatters.ts` adapts the provider-independent
Markdown/JSON quiz and flashcard formatting from `_artifact/formatters.py`, commit
`81b5ad87f39cca905818b43faf0f88e65e9206d0`. No authentication, Google API client,
HTML extraction or remote service integration is included.

本项目使用或在交付流程中调用以下第三方软件。该清单覆盖 Phase 0 直接依赖和 CI 工具；完整传递依赖由每次 CI 生成的 CycloneDX/SPDX SBOM 记录。

| 软件 | 固定版本 | 许可证 | 上游 |
|---|---:|---|---|
| ws / @types/ws | 8.21.3 / 8.18.1 | MIT；ws Copyright 2011 Einar Otto Stangvik, 2013 Arnout Kazemier and contributors, 2016 Luigi Pinca and contributors | https://github.com/websockets/ws |
| Vercel AI SDK / OpenAI-compatible Adapter | 7.0.93 / 3.0.44 | Apache-2.0；Copyright 2023 Vercel, Inc. | https://github.com/vercel/ai |
| Next.js | 15.5.24 | MIT | https://github.com/vercel/next.js |
| React / React DOM | 19.2.7 | MIT | https://github.com/facebook/react |
| Tailwind CSS / Tailwind PostCSS | 4.3.2 | MIT | https://github.com/tailwindlabs/tailwindcss |
| docx (test fixtures) | 9.7.1 | MIT | https://github.com/dolanmiu/docx |
| pdf-lib (test fixtures) | 1.17.1 | MIT | https://github.com/Hopding/pdf-lib |
| MarkItDown | 0.1.7 | MIT；Copyright Microsoft | https://github.com/microsoft/markitdown |
| TypeScript | 5.9.3 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| tsx | 4.22.4 | MIT | https://github.com/privatenumber/tsx |
| ESLint | 9.39.2 | MIT | https://github.com/eslint/eslint |
| Trivy | 0.74.0 | Apache-2.0 | https://github.com/aquasecurity/trivy |
| Syft | 1.51.1 | Apache-2.0 | https://github.com/anchore/syft |
| Grype | 0.118.0 | Apache-2.0 | https://github.com/anchore/grype |
| Gitleaks | 8.30.1 | MIT | https://github.com/gitleaks/gitleaks |
| Node.js | 24 Alpine image digest `sha256:e67514e…a7a4eaf` | MIT | https://github.com/nodejs/node |
| Alpine Linux | 3.24 image packages | package-specific open source licenses | https://www.alpinelinux.org |
| OpenSSL | 3.5.8-r0 Alpine packages | Apache-2.0 | https://www.openssl.org |
| Better Auth | 1.7.2 | MIT | https://github.com/better-auth/better-auth |
| Drizzle ORM | 0.45.2 | Apache-2.0 | https://github.com/drizzle-team/drizzle-orm |
| node-postgres | 8.23.0 | MIT | https://github.com/brianc/node-postgres |
| uuid | 14.0.2 | MIT | https://github.com/uuidjs/uuid |
| pgvector | 0.8.6 | PostgreSQL License | https://github.com/pgvector/pgvector |
| Nodemailer | 9.1.0 | MIT-0 | https://github.com/nodemailer/nodemailer |
| AWS SDK for JavaScript v3 (`client-s3`, `s3-request-presigner`) | 3.1122.0 | Apache-2.0 | https://github.com/aws/aws-sdk-js-v3 |
| BullMQ | 6.3.3 | MIT | https://github.com/taskforcesh/bullmq |
| node-redis | 6.2.1 | MIT | https://github.com/redis/node-redis |
| ts-fsrs | 5.4.2 | MIT；Copyright (c) 2026 Open Spaced Repetition | https://github.com/open-spaced-repetition/ts-fsrs |
| Redis container | 8.2.1 Alpine image digest `sha256:987c376c…1593232` | RSALv2 / SSPLv1 / AGPLv3 tri-license; bundled components vary | https://hub.docker.com/_/redis |

各软件版权归其贡献者所有，并按上游许可证提供。本文件不改变任何上游许可证条款。

## 文档解析

- Ajv 6.15.0：MIT，JSON Schema 结构校验。依赖分发包含原许可证。
- 百度智能云 OCR（通用文字识别标准版 general_basic）：商业 API，由 Job Worker 出网调用；不是本仓库分发的开源软件。凭证只存在 Worker 运行时环境变量。
