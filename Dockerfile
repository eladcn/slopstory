# syntax=docker/dockerfile:1

# Build the client bundle. The server has no build step (it runs from source via tsx), so this stage
# exists only to produce packages/client/dist.
FROM node:22 AS build
WORKDIR /app
# Manifests first, so `npm ci` is layer-cached until a dependency actually changes.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
RUN npm ci
# design/ has to be in this copy: packages/client/src/main.ts imports ../../../design/system/tokens.css,
# so Vite fails without it. The runtime stage below does not need it — the CSS is bundled into dist.
COPY . .
RUN npm run build

FROM node:22 AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
# tsx is a devDependency of @slopstory/server yet IS the production runtime (see the `ponytail:` note in
# packages/server/src/index.ts), so `npm ci --omit=dev` alone cannot boot the server: after the prod
# install, add tsx explicitly at the version the workspace pins (--no-save keeps the lockfile untouched).
# --ignore-scripts because the root `prepare` runs husky, which is a devDependency and is not installed
# here — the prod dependencies in this image need no install scripts.
RUN npm ci --omit=dev --ignore-scripts \
  && npm install --no-save --omit=dev --ignore-scripts "tsx@$(node -p 'require("./packages/server/package.json").devDependencies.tsx')"
# The server runs from TypeScript source, so its sources ship; the client ships only its built output.
COPY --from=build /app/packages/server/src packages/server/src
COPY --from=build /app/packages/shared/src packages/shared/src
COPY --from=build /app/packages/client/dist packages/client/dist
# The official node image ships an unprivileged `node` user; the server only reads these files and
# binds an unprivileged port, so the static serve works unchanged under it.
USER node
EXPOSE 2567
# Probes GET / on the port the server binds (PORT, default 2567) — the same request a player makes.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||2567)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "packages/server/src/index.ts"]
