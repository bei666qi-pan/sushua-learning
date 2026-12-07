# 镜像可在本机、CI 或经授权的服务器构建，Coolify 使用已验证的成品镜像。
# Node 24 内置 node:sqlite,无原生依赖 → 无需编译链,构建快且稳定
ARG NEXT_CACHE_IMAGE=empty-cache
ARG NODE_IMAGE=node:24-alpine@sha256:e67514e5d0f6c46656005e1b693b2ec9d52e80b641307de684d4a015ba7a4eaf

FROM scratch AS empty-cache
COPY ops/build-cache/empty/ /cache/
FROM ${NEXT_CACHE_IMAGE} AS compiler-cache

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN npm config set registry ${NPM_REGISTRY}
COPY package.json package-lock.json ./
COPY patches ./patches
# npm workspaces 必须在 npm ci 时已经存在,否则不会创建 workspace symlink。
COPY packages/job-contracts/package.json ./packages/job-contracts/package.json
COPY apps/job-worker/package.json ./apps/job-worker/package.json
# 构建阶段显式安装开发依赖，运行阶段只复制 standalone 制品。
RUN npm ci --include=dev --no-audit --no-fund && npm cache clean --force

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--max-old-space-size=1280
RUN node -e "require('esbuild').buildSync({entryPoints:['ops/release/health.mjs'],outfile:'ops/health.cjs',bundle:true,platform:'node',format:'cjs',target:'node24',external:['pg-native']})"
COPY --from=compiler-cache /cache/ /app/.next/cache/
RUN npm run build \
    && mv /app/.next/standalone/node_modules /app/standalone-node-modules

FROM scratch AS cache-export
COPY --from=build /app/.next/cache/ /cache/

FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/app/data \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1 \
    COURSE_EXTRACT_PYTHON=/opt/course/bin/python
# 运行阶段不需要 npm；移除其工具链攻击面，并精确安装已修复的 OpenSSL 包。
RUN sed -i 's#dl-cdn.alpinelinux.org#mirrors.aliyun.com#g' /etc/apk/repositories \
    && apk add --no-cache --upgrade \
      python3 py3-pip \
      libcrypto3=3.5.9-r0 \
      libssl3=3.5.9-r0 \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
COPY scripts/course/requirements.txt /app/scripts/course/requirements.txt
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN python3 -m venv /opt/course \
    && PIP_INDEX_URL=${PIP_INDEX_URL} /opt/course/bin/pip install --no-cache-dir -r /app/scripts/course/requirements.txt \
    && rm -rf /opt/course/lib/python*/site-packages/pip /opt/course/lib/python*/site-packages/pip-*.dist-info /opt/course/bin/pip* \
    && apk del py3-pip
RUN /opt/course/bin/python -I -c "import importlib.util,yt_dlp,yt_dlp_ejs,dns; assert importlib.util.find_spec('pip') is None"
COPY --from=build --chown=node:node /app/scripts/course/extract.py /app/scripts/course/media_formats.py ./scripts/course/
COPY --from=build --chown=node:node /app/standalone-node-modules ./node_modules
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/ops/health.cjs ./ops/health.cjs
COPY --from=build --chown=node:node /app/scripts/update-geoip.mjs ./scripts/update-geoip.mjs
COPY --from=build --chown=node:node /app/ops/release/verify-visual-runtime.mjs ./ops/verify-visual-runtime.mjs
RUN node ops/verify-visual-runtime.mjs
RUN mkdir -p /app/data && chown node:node /app/data
RUN apk add --no-cache --upgrade musl=1.2.6-r3 musl-utils=1.2.6-r3
ARG APP_VERSION=dev
LABEL org.opencontainers.image.revision=$APP_VERSION
ENV APP_VERSION=${APP_VERSION}
RUN printf '{"sha":"%s"}\n' "$APP_VERSION" > /app/release-version.json
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=15s --start-period=20s --retries=3 \
  CMD node ops/health.cjs --web
CMD ["node", "server.js"]
