# control-tower app image for EC2 (REQ-0023, DEC-0017): `docker compose --profile app up -d --build`.
# data/ and .local/ are mounted from the host (docker-compose.yml); the database is the compose `db` service.
FROM node:26-slim
WORKDIR /app
# corepack is no longer bundled with Node (25+), so pnpm comes from npm.
RUN npm install -g pnpm@12.23.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build
ENV NODE_ENV=production
EXPOSE 4310
CMD ["node", "packages/server/index.ts"]
