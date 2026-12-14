# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
RUN apk add --no-cache libc6-compat

ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_CLERK_INSTAGRAM_OAUTH_STRATEGY
ARG NEXT_PUBLIC_CONVEX_URL

ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY}
ENV NEXT_PUBLIC_CLERK_INSTAGRAM_OAUTH_STRATEGY=${NEXT_PUBLIC_CLERK_INSTAGRAM_OAUTH_STRATEGY}
ENV NEXT_PUBLIC_CONVEX_URL=${NEXT_PUBLIC_CONVEX_URL}

COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p /app/runtime \
  && npm run lint \
  && npm run typecheck \
  && npm run build

FROM node:22-alpine AS runner
WORKDIR /app
RUN apk add --no-cache libc6-compat font-dejavu ffmpeg \
  && fc-cache -f \
  && addgroup -g 1001 -S nodejs \
  && adduser -u 1001 -S nextjs -G nodejs

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && npm cache clean --force

COPY --from=builder --chown=nextjs:nodejs /app/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/runtime ./runtime
COPY --from=builder --chown=nextjs:nodejs /app/next.config.mjs ./next.config.mjs
COPY --from=builder --chown=nextjs:nodejs /app/lib/security ./lib/security
COPY --from=builder --chown=nextjs:nodejs /app/scripts/check-web-readiness.mjs ./scripts/check-web-readiness.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/run-verified-venue-hours.mjs /app/scripts/verified-venue-hours.mjs /app/scripts/verified-venue-hours-job.mjs ./scripts/
COPY --from=builder --chown=nextjs:nodejs /app/lib/domain/venues/normalization.ts ./lib/domain/venues/
COPY --from=builder --chown=nextjs:nodejs /app/lib/venues/venue-hours-cache.ts /app/lib/venues/venue-hours-requirement.ts /app/lib/venues/venue-lifecycle.ts ./lib/venues/
COPY --from=builder --chown=nextjs:nodejs /app/lib/taxonomy/venue-types.ts ./lib/taxonomy/venue-types.ts

RUN chmod a+x /app/runtime \
  && if [ -d /app/runtime/geodata ]; then \
       chmod a+x /app/runtime/geodata; \
     fi \
  && if [ -f /app/runtime/geodata/country.mmdb ]; then \
       chmod 0644 /app/runtime/geodata/country.mmdb; \
     fi

USER nextjs
EXPOSE 3000

CMD ["npm", "run", "start"]
