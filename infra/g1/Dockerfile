FROM node:24.23.0-bookworm-slim AS dependencies
WORKDIR /workspace
RUN npm install --global pnpm@12.21.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile

FROM dependencies AS backend
COPY apps/api/src/ apps/api/src/
COPY apps/worker/src/ apps/worker/src/
COPY packages/server/src/ packages/server/src/
COPY packages/shared/src/ packages/shared/src/
COPY database/migrations/ database/migrations/
COPY tests/g0/synthetic-pdf.ts tests/g0/synthetic-pdf.ts
COPY tests/g1/smoke.ts tests/g1/smoke.ts
COPY tests/g2/ tests/g2/
COPY tests/g3/ tests/g3/
COPY .models/Xenova/all-MiniLM-L6-v2/ .models/Xenova/all-MiniLM-L6-v2/
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
USER node

FROM dependencies AS web
COPY --chown=node:node apps/web/ apps/web/
COPY --chown=node:node packages/shared/src/ packages/shared/src/
RUN chown node:node /workspace/apps/web
ENV NEXT_TELEMETRY_DISABLED=1
USER node
RUN node apps/web/node_modules/next/dist/bin/next build apps/web
ENV NODE_ENV=production
CMD ["node", "apps/web/node_modules/next/dist/bin/next", "start", "apps/web", "--hostname", "0.0.0.0"]
