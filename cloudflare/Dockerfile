# The read-only API for the hosted demo: the Relate store plus the Node server. It serves /api and the avatar
# lookup only; the UI comes from Workers static assets and every image from R2 (see cloudflare/src/index.ts).
# Build context is the repo root (set by build_context in wrangler.jsonc). Needs data/photograph (committed).

# the bundle is plain JS, so build it on the host's own architecture
FROM --platform=$BUILDPLATFORM node:22-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
RUN npm ci
COPY tsconfig.json ./
COPY src src
RUN npx esbuild src/server/index.ts --bundle --platform=node --format=esm --target=node22 --outfile=server.mjs \
      --external:@relate/relate --external:sharp --external:onnxruntime-node \
      --banner:js="import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);"

# Cloudflare runs linux/amd64; Relate and sharp install their native builds for the platform they're installed on
# Relate's Linux library needs glibc 2.39 or newer (bookworm has 2.36)
FROM --platform=linux/amd64 node:22-trixie-slim
WORKDIR /app
COPY cloudflare/runtime-package.json package.json
RUN npm install --omit=dev && npm cache clean --force
COPY --from=build /app/server.mjs ./
COPY datasets datasets
COPY data/photograph data/photograph
ENV HOST=0.0.0.0 PORT=8080 PHOTOGRAPH_READ_ONLY=1 PHOTOGRAPH_DATA=/app/data PHOTOGRAPH_STORE=/app/data/photograph \
    PHOTOGRAPH_CACHE_DIR=/tmp/cache/openrouter \
    PHOTOGRAPH_MEDIA_URL=same-origin
EXPOSE 8080
CMD ["node", "server.mjs"]
