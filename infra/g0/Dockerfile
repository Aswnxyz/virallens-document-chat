FROM node:24.23.0-bookworm-slim
WORKDIR /workspace

RUN npm install --global pnpm@12.21.0 \
    && install -d -o node -g node /workspace/artifacts

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile

COPY apps/worker/src/ apps/worker/src/
COPY packages/server/src/ packages/server/src/
COPY packages/shared/src/ packages/shared/src/
COPY tests/g0/ tests/g0/
COPY .models/Xenova/all-MiniLM-L6-v2/ .models/Xenova/all-MiniLM-L6-v2/

USER node
