# The deploy trial as a container, for Cloud Run and any host that runs one
# (Azure Container Apps, AWS App Runner or ECS, Fly, Render, Railway).
# Built from the repository root, since the Pexis packages are not on npm yet:
#
#   docker build -f examples/deploy-trial/Dockerfile -t pexis-trial .
#   docker run -p 8080:8080 -e SITE_ORIGIN=http://localhost:8080 pexis-trial

FROM node:24-slim AS build
WORKDIR /repo
COPY . .
RUN npm ci --no-audit --no-fund \
 && npm run build \
 && cd examples/deploy-trial && node ../../packages/cli/dist/cli.js build \
 && cd /repo && npm prune --omit=dev --no-audit --no-fund

FROM node:24-slim
WORKDIR /repo
# Cloud Run sends requests to PORT on every interface, through one proxy.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 PEXIS_TRUSTED_PROXIES=1
COPY --from=build --chown=node:node /repo /repo
USER node
EXPOSE 8080
CMD ["node", "examples/deploy-trial/.pexis/build/server.js"]
