/** Describe pets in animal photos (cheap vision pass): tsx scripts/pets.ts album1 [album2 ...] */
import { describePets } from "../src/ingest/pets.js";
for (const lib of process.argv.slice(2)) await describePets(lib);
