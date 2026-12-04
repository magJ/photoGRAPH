#!/usr/bin/env node
/**
 * photoGRAPH command line.
 *   ingest  --library <name> --dir <folder> [--sidecar metadata.json] [--limit N] [--stages exif,derive,vision,embed,faces]
 *   build   [--store data/photograph.rl] [--libraries a,b]
 *   query   <name> [--param value ...]     run a named query
 *   ask     "<question>"                    natural language -> Cypher -> rows
 *   cost                                     OpenRouter spend so far
 */
import { loadEnv } from "./env.js";
import { spentSoFar } from "./llm/openrouter.js";
import { parseArgs } from "./args.js";

loadEnv();

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  switch (cmd) {
    case "ingest": {
      const { ingest } = await import("./ingest/pipeline.js");
      if (!flags.library || !flags.dir) throw new Error("ingest needs --library and --dir");
      await ingest({
        library: flags.library,
        dir: flags.dir,
        sidecar: flags.sidecar,
        limit: flags.limit ? Number(flags.limit) : undefined,
        stages: flags.stages?.split(","),
      });
      if (flags.stages?.includes("faces")) {
        const { detectFacesForLibrary } = await import("./ingest/faces-onnx.js");
        await detectFacesForLibrary(flags.library);
      }
      console.log(`OpenRouter spend so far: $${spentSoFar().toFixed(4)}`);
      break;
    }
    case "build": {
      const { buildStore } = await import("./graph/build.js");
      await buildStore({ store: flags.store, libraries: flags.libraries?.split(","), nameWithLlm: flags["no-llm"] !== "true" });
      break;
    }
    case "query": {
      const { runNamedQueryCli } = await import("./queries/cli.js");
      await runNamedQueryCli(positional[0], flags);
      break;
    }
    case "ask": {
      const { askCli } = await import("./llm/ask.js");
      await askCli(positional.join(" "), flags);
      break;
    }
    case "cost":
      console.log(`$${spentSoFar().toFixed(4)}`);
      break;
    default:
      console.log("usage: photograph <ingest|build|query|ask|cost> ... (see src/cli.ts)");
      process.exitCode = cmd ? 1 : 0;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
