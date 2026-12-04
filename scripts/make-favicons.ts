/** Render PNG favicons/app icons from web/public/brand/photoGRAPH-app-icon.svg. Usage: tsx scripts/make-favicons.ts */
import { readFileSync, copyFileSync } from "node:fs";
import sharp from "sharp";
const src = readFileSync("web/public/brand/photoGRAPH-app-icon.svg");
const out: [string, number][] = [
  ["web/public/favicon-16.png", 16],
  ["web/public/favicon-32.png", 32],
  ["web/public/apple-touch-icon.png", 180],
  ["web/public/icon-192.png", 192],
  ["web/public/icon-512.png", 512],
];
for (const [file, size] of out) {
  await sharp(src, { density: Math.ceil((72 * size) / 120) * 2 }).resize(size, size).png({ compressionLevel: 9 }).toFile(file);
  console.log(file, size);
}
copyFileSync("web/public/brand/photoGRAPH-app-icon.svg", "web/public/favicon.svg");
await sharp(src, { density: 600 }).resize(512, 512).png().toFile("docs/img/logo-app-icon.png");
