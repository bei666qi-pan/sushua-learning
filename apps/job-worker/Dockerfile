ARG NODE_IMAGE=node:24-alpine@sha256:e67514e5d0f6c46656005e1b693b2ec9d52e80b641307de684d4a015ba7a4eaf
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY patches ./patches
COPY apps/job-worker/package.json ./apps/job-worker/package.json
COPY packages/job-contracts/package.json ./packages/job-contracts/package.json
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN npm ci --include=dev --no-audit --no-fund --registry=${NPM_REGISTRY} && npm cache clean --force
FROM deps AS production-deps
RUN npm prune --omit=dev --no-audit --no-fund && npm cache clean --force

FROM deps AS build
COPY tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
COPY src ./src
COPY scripts/migrate-postgres.ts scripts/migrate-postgres.ts
COPY scripts/course/extract.py scripts/course/media_formats.py scripts/course/requirements.txt scripts/course/
COPY ops/release/queue.mjs ops/release/health.mjs dist/job-worker/
RUN ./node_modules/.bin/esbuild apps/job-worker/src/index.ts --bundle --platform=node --format=esm --packages=external --alias:@sushua/job-contracts=./packages/job-contracts/src/index.ts --outfile=dist/job-worker/index.mjs \
    && ./node_modules/.bin/esbuild scripts/migrate-postgres.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/job-worker/migrate.mjs
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN sed -i 's#dl-cdn.alpinelinux.org#mirrors.aliyun.com#g' /etc/apk/repositories \
    && apk add --no-cache --upgrade ffmpeg python3 py3-pip \
       libjpeg zlib libxml2 libxslt libffi \
       libcrypto3=3.5.9-r0 libssl3=3.5.9-r0 \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
# Stable Python dependency layer: code and release SHA are copied only after installation.
COPY packages/markitdown-adapter/requirements.txt /opt/markitdown-adapter/requirements.txt
COPY scripts/course/requirements.txt /app/scripts/course/requirements.txt
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN export PIP_INDEX_URL=${PIP_INDEX_URL} PIP_DEFAULT_TIMEOUT=30 \
    && apk add --no-cache --virtual .markitdown-build \
      gcc musl-dev libffi-dev jpeg-dev zlib-dev libxml2-dev libxslt-dev \
    && python3 -m venv /opt/markitdown \
    && /opt/markitdown/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/markitdown/bin/pip install --no-cache-dir --no-deps markitdown==0.1.7 \
    && /opt/markitdown/bin/pip install --no-cache-dir -r /opt/markitdown-adapter/requirements.txt \
    && /opt/markitdown/bin/pip install --no-cache-dir -r /app/scripts/course/requirements.txt \
    && rm -rf /opt/markitdown/lib/python*/site-packages/pip /opt/markitdown/lib/python*/site-packages/pip-*.dist-info /opt/markitdown/bin/pip* \
    && apk del .markitdown-build \
    && chown -R node:node /opt/markitdown /opt/markitdown-adapter
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/src/db/postgres/migrations ./src/db/postgres/migrations
COPY --from=build --chown=node:node /app/packages/markitdown-adapter /opt/markitdown-adapter
COPY --from=build --chown=node:node /app/scripts/course ./scripts/course
COPY --chown=node:node scripts/update-geoip.mjs ./scripts/update-geoip.mjs
USER root
# Bundled PDF helpers resolve ../../../packages from /app/dist/job-worker.
RUN mkdir -p /packages && ln -s /opt/markitdown-adapter /packages/markitdown-adapter
RUN apk add --no-cache --upgrade musl=1.2.6-r3 musl-utils=1.2.6-r3 libxslt=1.1.43-r4
ARG APP_VERSION=dev
LABEL org.opencontainers.image.revision=$APP_VERSION
ENV APP_VERSION=$APP_VERSION
USER node
ENV COURSE_EXTRACT_PYTHON=/opt/markitdown/bin/python
ENV MARKITDOWN_PYTHON=/opt/markitdown/bin/python
ENV MARKITDOWN_SCRIPT=/opt/markitdown-adapter/sushua_markitdown/convert.py
ENV PYTHONPATH=/opt/markitdown-adapter/stubs
RUN /opt/markitdown/bin/python -m unittest discover -s /opt/markitdown-adapter/tests -p 'test_pdf_tables.py'
RUN /opt/markitdown/bin/python -I -c "import importlib.util,yt_dlp,yt_dlp_ejs,dns,pdfplumber,pypdf; assert importlib.util.find_spec('pip') is None"
HEALTHCHECK --interval=15s --timeout=10s --start-period=30s CMD node dist/job-worker/health.mjs
CMD ["node", "dist/job-worker/index.mjs"]
