# syntax=docker/dockerfile:1
# Multi-CLI AutoWonder executor runtime. Build from this directory:
#   podman build -t localhost/autowonder-cli-executor:local .
ARG NODE_IMAGE=node:22.22.2-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM ${NODE_IMAGE}
# python3 provides EFS-aware zip extraction for task packages (capsule.ts falls back to tar).
RUN apk add --no-cache python3
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
WORKDIR /home/node
ENTRYPOINT ["node", "/app/dist/main.js"]
