# AWS Lambda image for the read-only demo (API, UI, store and thumbnails). Not needed to run photoGRAPH locally.
# Run `npm run setup` first so data/photograph and data/derived exist, then from the repo root:
#   docker build --platform linux/arm64 -f lambda.Dockerfile -t photograph-lambda .
# Use linux/amd64 for x86 functions. Suggested settings: 2048 MB memory, 30 s timeout, a Function URL, and
# OPENROUTER_API_KEY in the environment if you want Ask. To serve photos from a CDN instead, set
# PHOTOGRAPH_MEDIA_URL and drop the thumbs copy (face crops are made from previews, so keep those).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
RUN npm ci
COPY tsconfig.json ./
COPY src src
COPY web web
RUN npm run build-web && npm run build-lambda

FROM public.ecr.aws/lambda/nodejs:22
WORKDIR ${LAMBDA_TASK_ROOT}
COPY lambda/package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY --from=build /app/dist-lambda/index.mjs ./
COPY --from=build /app/web/dist ./web/dist
COPY datasets/sources.json ./datasets/
COPY data/photograph ./data/photograph
COPY data/derived/thumbs ./data/derived/thumbs
COPY data/derived/previews ./data/derived/previews
ENV PHOTOGRAPH_DATA=/var/task/data PHOTOGRAPH_STORE=/var/task/data/photograph
CMD ["index.handler"]
