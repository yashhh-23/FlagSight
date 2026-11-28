FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/core/package.json ./packages/core/
COPY flagguard-api/package.json ./flagguard-api/
COPY flagguard-web/package.json ./flagguard-web/
COPY demo-app/package.json ./demo-app/

RUN npm ci

COPY packages/core/ ./packages/core/
COPY flagguard-web/ ./flagguard-web/

ARG NEXT_PUBLIC_API_URL="http://localhost:4000"
ARG NEXT_PUBLIC_FLAGSMITH_URL="http://localhost:8000/api/v1"
ARG NEXT_PUBLIC_DEMO_APP_URL="http://localhost:3001"
ARG NEXT_PUBLIC_FLAGGUARD_API_KEY=""
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_FLAGSMITH_URL=$NEXT_PUBLIC_FLAGSMITH_URL
ENV NEXT_PUBLIC_DEMO_APP_URL=$NEXT_PUBLIC_DEMO_APP_URL
ENV NEXT_PUBLIC_FLAGGUARD_API_KEY=$NEXT_PUBLIC_FLAGGUARD_API_KEY

RUN npm --workspace=@flagsight/core run build && npm --workspace=flagguard-web run build

FROM node:20-alpine AS runner
WORKDIR /app

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

COPY --from=builder /app/flagguard-web/.next/standalone ./
COPY --from=builder /app/flagguard-web/.next/static ./flagguard-web/.next/static

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV NODE_ENV=production

CMD ["node", "flagguard-web/server.js"]
