/**
 * Starts the photoGRAPH server for a recording. It is the normal server; it has its own entry file only so that
 * tools which restart the app by matching "src/server/index.ts" (`pkill -f …`) don't stop a recording halfway.
 */
import "../../src/server/index.js";
