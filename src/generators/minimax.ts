import {
  cleanText,
  extractMainHtml,
  extractMetaDescription,
  extractTitle,
  fetchText,
  mapWithConcurrency,
  markdownToHtml,
  truncateSummary,
} from "../http.ts";
import { normalizeItemUrl } from "../rss.ts";
import type { FeedItem, FeedSpec } from "../types.ts";

const SITEMAP_URL = "https://www.minimax.cn/sitemap.xml";
const MODELS_MD_URL = "https://platform.minimax.cn/docs/release-notes/models.md";

function stripMintlifyPreamble(markdown: string): string {
  let text = markdown.replace(/\r\n?/g, "\n");
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---\n", 4);
    if (end !== -1) text = text.slice(end + 5);
  }
  text = text.replace(/^\s*(?:>\s*.*\n)+\s*/m, "");
  return text.trim();
}

function extractJsonLdDate(html: string): Date | null {
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = (match[1] ?? "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const stack = [parsed];
      while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node)) {
          stack.push(...node);
          continue;
        }
        const rec = node as Record<string, unknown>;
        for (const key of ["datePublished", "dateModified"]) {
          const val = rec[key];
          if (typeof val === "string" && val.trim()) {
            const d = new Date(val.trim());
            if (!Number.isNaN(d.getTime())) return d;
          }
        }
        if (rec["@graph"]) stack.push(rec["@graph"]);
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }
  return null;
}

function isNonAiGovernancePost(url: string): boolean {
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // Keep raw url
  }
  return /(?:未成年人网络保护|社会责任报告|privacy|terms)/i.test(decoded);
}

export function parseMinimaxModelsMarkdown(markdown: string): FeedItem[] {
  const cleaned = stripMintlifyPreamble(markdown);
  const lines = cleaned.split("\n");
  const items: FeedItem[] = [];
  let currentDate: Date | null = null;
  let currentItem: { title: string; url: string; publishedAt: Date; descLines: string[] } | null = null;

  const flush = () => {
    if (!currentItem) return;
    const desc = cleanText(
      currentItem.descLines
        .join(" ")
        .replace(/^>\s*/gm, "")
        .replace(/[*_`]/g, ""),
    );
    items.push({
      title: `MiniMax 模型发布：${currentItem.title}`,
      url: currentItem.url,
      publishedAt: currentItem.publishedAt,
      summary: truncateSummary(desc || currentItem.title, 480),
      contentHtml: markdownToHtml(`### ${currentItem.title}\n\n${desc}`),
      categories: ["MiniMax", "模型发布"],
    });
    currentItem = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const dateHeading = /^##\s+(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(line);
    if (dateHeading) {
      flush();
      const iso = `${dateHeading[1]}-${dateHeading[2]!.padStart(2, "0")}-${dateHeading[3]!.padStart(2, "0")}T00:00:00+08:00`;
      const parsed = new Date(iso);
      currentDate = Number.isNaN(parsed.getTime()) ? null : parsed;
      continue;
    }

    const cardMatch = /^>\s*\[card\]\s*\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(line);
    if (cardMatch && currentDate) {
      flush();
      currentItem = {
        title: cleanText(cardMatch[1]!),
        url: cardMatch[2]!.trim(),
        publishedAt: currentDate,
        descLines: [],
      };
      continue;
    }

    if (currentItem) {
      if (line === ">") continue;
      if (line.startsWith(">")) {
        const text = line.replace(/^>\s*/, "").trim();
        if (text) currentItem.descLines.push(text);
      } else if (line === "") {
        flush();
      }
    }
  }
  flush();
  return items;
}

async function fetchMinimaxSiteItems(): Promise<FeedItem[]> {
  const xml = await fetchText(SITEMAP_URL);
  const entries: Array<{ loc: string; lastmod: Date | null }> = [];
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const block = match[1] ?? "";
    const loc = (/<loc>([^<]+)<\/loc>/.exec(block)?.[1] ?? "").trim();
    if (!/^https:\/\/www\.minimax\.cn\/(?:news|blog)\/.+/.test(loc)) continue;
    if (isNonAiGovernancePost(loc)) continue;
    const lastmodStr = (/<lastmod>([^<]+)<\/lastmod>/.exec(block)?.[1] ?? "").trim();
    const lastmod = lastmodStr ? new Date(lastmodStr) : null;
    entries.push({
      loc,
      lastmod: lastmod && !Number.isNaN(lastmod.getTime()) ? lastmod : null,
    });
  }

  entries.sort((a, b) => (b.lastmod?.getTime() ?? 0) - (a.lastmod?.getTime() ?? 0));
  const selected = entries.slice(0, 15);

  const items = await mapWithConcurrency(selected, 4, async (entry): Promise<FeedItem | null> => {
    try {
      const html = await fetchText(entry.loc);
      const publishedAt = extractJsonLdDate(html) ?? entry.lastmod;
      if (!publishedAt) return null;

      const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? "";
      const docTitle = extractTitle(html)
        .replace(/\s*-\s*MiniMax\s*(?:News|Blog|研究|新闻资讯)?\s*\|\s*MiniMax$/i, "")
        .replace(/\s*\|\s*MiniMax$/i, "");
      const title = cleanText(h1 ? h1.replace(/<[^>]+>/g, " ") : docTitle) || docTitle;
      if (!title) return null;

      const { html: contentHtml, text } = extractMainHtml(html);
      const metaDesc = extractMetaDescription(html);
      const summary = truncateSummary(metaDesc || text || title, 480);
      const isBlog = entry.loc.includes("/blog/");

      return {
        title,
        url: entry.loc,
        publishedAt,
        summary,
        contentHtml: contentHtml || `<p>${cleanText(summary)}</p>`,
        categories: ["MiniMax", isBlog ? "技术博客" : "官方新闻"],
      };
    } catch {
      return null;
    }
  });

  return items.filter((item): item is FeedItem => item !== null);
}

async function generateMinimaxItems(): Promise<FeedItem[]> {
  const [siteRes, modelsRes] = await Promise.allSettled([
    fetchMinimaxSiteItems(),
    fetchText(MODELS_MD_URL).then(parseMinimaxModelsMarkdown),
  ]);

  const combined: FeedItem[] = [];
  if (siteRes.status === "fulfilled") combined.push(...siteRes.value);

  const seenUrls = new Set(
    combined.map(item => normalizeItemUrl(item.url)).filter((u): u is string => u !== null),
  );

  if (modelsRes.status === "fulfilled") {
    for (const item of modelsRes.value) {
      const key = normalizeItemUrl(item.url);
      if (key && !seenUrls.has(key)) {
        seenUrls.add(key);
        combined.push(item);
      }
    }
  }

  if (combined.length === 0) {
    const err = siteRes.status === "rejected" ? siteRes.reason : modelsRes.status === "rejected" ? modelsRes.reason : new Error("No MiniMax items parsed");
    throw err;
  }

  return combined
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .slice(0, 20);
}

export const minimaxSpec: FeedSpec = {
  id: "minimax",
  fileName: "feed_minimax.xml",
  title: "MiniMax 官方动态",
  link: "https://www.minimax.cn/news",
  description: "MiniMax（稀宇科技）官方新闻、技术研究博客及开放平台模型发布动态。",
  language: "zh-CN",
  generate: generateMinimaxItems,
};
