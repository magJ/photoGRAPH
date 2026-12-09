#!/usr/bin/env node
/**
 * photoGRAPH command line.
 *
 *   npm run ingest -- <folder> [options]   add a folder of photos (see below)
 *   npm run build-graph                    rebuild the Relate store from the ingested records
 *   npm run libraries [-- enable|disable <id> ...]   list libraries, or leave some out of the store (their data is kept)
 *
 * ingest options:
 *   --library <id>     library id (default: the folder name)
 *   --label <name>     friendly name shown in the app (default: the folder name, tidied)
 *   --seeds <file>     known people with reference photos (see README)
 *   --sidecar <file>   optional {file: {latitude, longitude, time}} for photos without EXIF
 *   --limit <n>        only the first n photos (try a small batch first)
 *   --yes              don't ask before spending on OpenRouter
 *   --local            no OpenRouter calls: EXIF, thumbnails and faces only
 *   --no-llm           skip the LLM extras (event titles, place translation, pet grouping)
 *   --osm              name places with OpenStreetMap (sends photo coordinates to nominatim.openstreetmap.org)
 *   --no-build         don't rebuild the store afterwards
 */
import { parseArgs } from "./args.js";
import { loadEnv } from "./env.js";

loadEnv();

const USAGE = `usage:
  npm run ingest -- <folder> [--library id] [--label name] [--seeds file] [--limit n] [--yes] [--local] [--no-llm] [--osm] [--no-build]
  npm run build-graph [-- --store path] [--libraries a,b] [--no-llm]
  npm run libraries [-- enable|disable <id> ...]   then run build-graph`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  const on = (k: string) => flags[k] === "true";
  switch (cmd) {
    case "ingest": {
      if (!positional[0]) throw new Error(`ingest needs a folder of photos\n${USAGE}`);
      const { ingestFolder } = await import("./ingest/run.js");
      await ingestFolder({
        dir: positional[0],
        library: flags.library,
        label: flags.label,
        sidecar: flags.sidecar,
        seeds: flags.seeds,
        limit: flags.limit ? Number(flags.limit) : undefined,
        yes: on("yes"),
        local: on("local"),
        noLlm: on("no-llm"),
        osm: on("osm"),
        noBuild: on("no-build"),
        store: flags.store,
      });
      break;
    }
    case "build": {
      const { buildStore } = await import("./graph/build.js");
      await buildStore({ store: flags.store, libraries: flags.libraries?.split(","), nameWithLlm: !on("no-llm") });
      break;
    }
    case "libraries": {
      const { disabledLibraries, setLibraryEnabled, libraryLabels, dataRoot } = await import("./ingest/pipeline.js");
      const { readdirSync, existsSync } = await import("node:fs");
      const { join } = await import("node:path");
      const [action, ...ids] = positional;
      const all = existsSync(join(dataRoot(), "ingest")) ? readdirSync(join(dataRoot(), "ingest")).sort() : [];
      if (action === "enable" || action === "disable") {
        if (!ids.length) throw new Error(`${action} needs one or more library ids\n${USAGE}`);
        for (const id of ids) {
          if (!all.includes(id)) throw new Error(`no such library: ${id} (have: ${all.join(", ")})`);
          setLibraryEnabled(id, action === "enable");
        }
        console.log(`${action}d ${ids.join(", ")}. Run \`npm run build-graph\` to apply.`);
      } else if (action) throw new Error(USAGE);
      const off = new Set(disabledLibraries());
      for (const id of all) console.log(`${off.has(id) ? "off" : "on "}  ${id}  ${libraryLabels()[id] ?? ""}`);
      break;
    }
    default:
      console.log(USAGE);
      process.exitCode = cmd ? 1 : 0;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
