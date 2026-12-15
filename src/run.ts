import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bytedanceSeedSpec } from "./generators/bytedance-seed.ts";
import { cnOpenModelsSpec } from "./generators/cn-open-models.ts";
import { deepseekSpec } from "./generators/deepseek.ts";
import { kimiSpec } from "./generators/kimi.ts";
import { minimaxSpec } from "./generators/minimax.ts";
import { zhipuSpec } from "./generators/zhipu.ts";
import { buildRssXml } from "./rss.ts";
import type { FeedSpec } from "./types.ts";

const ALL_SPECS: FeedSpec[] = [
  deepseekSpec,
  kimiSpec,
  zhipuSpec,
  minimaxSpec,
  bytedanceSeedSpec,
  cnOpenModelsSpec,
];

interface RunResult {
  id: string;
  fileName: string;
  count: number;
  latest: string | null;
  status: "updated" | "unchanged" | "preserved_on_error" | "failed";
  error?: string;
}

async function readExisting(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const onlyArg = args.find(arg => arg.startsWith("--only="))?.slice("--only=".length);
  const strict = args.includes("--strict");
  const selectedIds = onlyArg ? new Set(onlyArg.split(",").map(s => s.trim()).filter(Boolean)) : null;

  const specs = selectedIds
    ? ALL_SPECS.filter(spec => selectedIds.has(spec.id))
    : ALL_SPECS;

  if (specs.length === 0) {
    throw new Error(`No matching feeds for --only=${onlyArg}`);
  }

  const feedsDir = resolve(import.meta.dirname, "..", "feeds");
  await mkdir(feedsDir, { recursive: true });

  const results: RunResult[] = [];
  let failures = 0;

  for (const spec of specs) {
    const outPath = join(feedsDir, spec.fileName);
    const previousXml = await readExisting(outPath);
    try {
      const items = await spec.generate();
      if (items.length === 0) {
        throw new Error("Generator returned 0 items");
      }

      const xml = buildRssXml(
        {
          fileName: spec.fileName,
          title: spec.title,
          link: spec.link,
          description: spec.description,
          language: spec.language,
        },
        items,
      );

      const latestDate = items
        .map(item => item.publishedAt.getTime())
        .filter(ms => Number.isFinite(ms))
        .sort((a, b) => b - a)[0];
      const latest = latestDate ? new Date(latestDate).toISOString() : null;

      if (previousXml === xml) {
        results.push({ id: spec.id, fileName: spec.fileName, count: items.length, latest, status: "unchanged" });
      } else {
        await writeFile(outPath, xml, "utf8");
        results.push({ id: spec.id, fileName: spec.fileName, count: items.length, latest, status: "updated" });
      }
    } catch (error) {
      failures += 1;
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[warn] ${spec.id} failed: ${message}`);
      results.push({
        id: spec.id,
        fileName: spec.fileName,
        count: 0,
        latest: null,
        status: previousXml ? "preserved_on_error" : "failed",
        error: message,
      });
    }
  }

  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));

  if ((strict && failures > 0) || failures === specs.length) {
    process.exitCode = 1;
  }
}

await main();
