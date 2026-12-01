# The image Fly.io runs: the server, the few packages it needs, and the built app.
# Node 24 runs the server's TypeScript as it is and has SQLite built in.

FROM node:24-slim AS base
WORKDIR /app

# pnpm, at the version pnpm-lock.yaml was written with.
FROM base AS pnpm
RUN npm install --global pnpm@11.14.0
COPY package.json pnpm-lock.yaml ./

# Everything, to type-check the code and build the app into dist/.
FROM pnpm AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# Only the packages that are needed while it runs.
FROM pnpm AS packages
RUN pnpm install --frozen-lockfile --prod

FROM base
ENV NODE_ENV=production
COPY --from=packages /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY --from=build /app/dist ./dist

# It runs as root. The volume Fly mounts for the database belongs to root, and
# the machine holds nothing but this app.
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.ts"]
