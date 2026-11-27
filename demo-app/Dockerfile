FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/core/package.json ./packages/core/
COPY flagguard-api/package.json ./flagguard-api/
COPY flagguard-web/package.json ./flagguard-web/
COPY demo-app/package.json ./demo-app/

RUN npm ci

COPY demo-app/ ./demo-app/

ARG NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY=""
ARG NEXT_PUBLIC_FLAGSMITH_API_URL="http://localhost:8000/api/v1"
ARG PUBLIC_WEB_ORIGIN=""
ARG ALLOWED_FRAME_ANCESTORS=""
ARG FLAGGUARD_WEB_PORT="3000"
ARG FLAGSMITH_PORT="8000"
ARG DEMO_APP_PORT="3001"

ENV NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY=$NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY
ENV NEXT_PUBLIC_FLAGSMITH_API_URL=$NEXT_PUBLIC_FLAGSMITH_API_URL
ENV PUBLIC_WEB_ORIGIN=$PUBLIC_WEB_ORIGIN
ENV ALLOWED_FRAME_ANCESTORS=$ALLOWED_FRAME_ANCESTORS
ENV FLAGGUARD_WEB_PORT=$FLAGGUARD_WEB_PORT
ENV FLAGSMITH_PORT=$FLAGSMITH_PORT
ENV DEMO_APP_PORT=$DEMO_APP_PORT

RUN npm --workspace=demo-app run build

FROM node:20-alpine AS runner
WORKDIR /app

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

COPY --from=builder /app/demo-app/.next/standalone ./
COPY --from=builder /app/demo-app/.next/static ./demo-app/.next/static

USER nextjs

EXPOSE 3001
ENV PORT=3001
ENV HOSTNAME="0.0.0.0"
ENV NODE_ENV=production

CMD ["node", "demo-app/server.js"]
