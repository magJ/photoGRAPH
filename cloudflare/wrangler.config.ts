import { defineWranglerConfig } from "wrangler/experimental-config";

export default defineWranglerConfig({
  // the built UI (npm run build-web)
  assetsDirectory: "../web/dist",
});
