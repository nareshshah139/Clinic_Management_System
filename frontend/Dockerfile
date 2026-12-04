# Build from the repo root:
#   docker build -f frontend/Dockerfile -t cms-frontend .
FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
COPY shared-types ./shared-types
RUN npm ci --workspace=frontend --workspace=shared-types --include-workspace-root=false --no-audit --no-fund

FROM deps AS builder
COPY frontend ./frontend
ENV NEXT_OUTPUT=standalone
RUN npm run build --workspace=frontend

FROM node:20-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
COPY --from=builder --chown=node:node /app/frontend/.next/standalone ./
COPY --from=builder --chown=node:node /app/frontend/.next/static ./frontend/.next/static
COPY --from=builder --chown=node:node /app/frontend/public ./frontend/public
USER node
EXPOSE 3000
CMD ["node", "frontend/server.js"]
