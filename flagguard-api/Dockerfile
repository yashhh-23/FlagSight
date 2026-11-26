# Multi-stage Playwright image for FlagGuard API
FROM mcr.microsoft.com/playwright:v1.44.0-jammy AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/core/package.json ./packages/core/
COPY flagguard-api/package.json ./flagguard-api/
COPY flagguard-web/package.json ./flagguard-web/
COPY demo-app/package.json ./demo-app/

RUN npm ci

COPY packages/core/ ./packages/core/
COPY flagguard-api/ ./flagguard-api/

RUN npm --workspace=@flagsight/core run build && npm --workspace=flagguard-api run build

FROM mcr.microsoft.com/playwright:v1.44.0-jammy AS runner
WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/core/package.json ./packages/core/
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY flagguard-api/package.json ./flagguard-api/
COPY flagguard-web/package.json ./flagguard-web/
COPY demo-app/package.json ./demo-app/

RUN npm ci --omit=dev --workspace=flagguard-api --workspace=@flagsight/core

COPY --from=builder /app/flagguard-api/dist ./flagguard-api/dist

RUN mkdir -p /app/data && chown -R pwuser:pwuser /app
USER pwuser

EXPOSE 4000
ENV PORT=4000
ENV NODE_ENV=production
ENV HISTORY_STORE_PATH=/app/data/history.json

CMD ["node", "flagguard-api/dist/src/index.js"]
