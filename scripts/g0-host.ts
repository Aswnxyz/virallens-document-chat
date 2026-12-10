import { arch, freemem, platform, totalmem } from "node:os";
import { memoryUsage } from "node:process";

console.log(JSON.stringify({
  node: process.version,
  platform: platform(),
  architecture: arch(),
  hostTotalBytes: totalmem(),
  hostFreeBytes: freemem(),
  processRssBytes: memoryUsage.rss(),
}, null, 2));
