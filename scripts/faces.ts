/** Run local face detection for one or more libraries: tsx scripts/faces.ts album1 [album2 ...] */
import { detectFacesForLibrary } from "../src/ingest/faces-onnx.js";
for (const lib of process.argv.slice(2)) await detectFacesForLibrary(lib);
