/**
 * AWS Lambda entry point (Function URL, API Gateway HTTP API, or ALB). The same Hono app as `npm start`,
 * always read-only: each warm instance opens the store once and keeps it in memory.
 * Build with `npm run build-lambda`; image: lambda.Dockerfile.
 */
import { handle } from "hono/aws-lambda";
import { DEFAULT_STORE } from "../graph/build.js";
import { createApp } from "./app.js";

// Lambda's filesystem is read-only apart from /tmp, where the face-crop and model-call caches go
process.env.PHOTOGRAPH_FACE_CACHE ??= "/tmp/faces";
process.env.PHOTOGRAPH_CACHE_DIR ??= "/tmp/cache/openrouter";

let cached: ReturnType<typeof handle> | undefined;

export const handler: ReturnType<typeof handle> = (event, context) => {
  cached ??= handle(createApp({ store: process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE, readOnly: true }).app);
  return cached(event, context);
};
