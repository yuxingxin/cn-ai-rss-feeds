import {
  cleanText,
  extractMainHtml,
  extractMetaDescription,
  extractTitle,
  fetchOptionalText,
  fetchText,
  mapWithConcurrency,
  markdownToHtml,
  shortHash,
  stripHtmlTags,
  truncateSummary,
} from "../http.ts";
import type { FeedItem, FeedSpec } from "../types.ts";

const BLOG_INDEX_URL = "https://www.kimi.com/blog/";
const CHANGELOG_MD_URL = "https://platform.kimi.com/docs/changelog.md";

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
        const pubDate = typeof rec.datePublished === "string" && rec.datePublished.trim()
          ? parseFlexibleDate(rec.datePublished)
          : null;
        const modDate = typeof rec.dateModified === "string" && rec.dateModified.trim()
          ? parseFlexibleDate(rec.dateModified)
          : null;
        if (pubDate && modDate && pubDate.getTime() > modDate.getTime()) {
          return modDate;
        }
        if (pubDate) return pubDate;
        if (modDate) return modDate;
        if (rec["@graph"]) stack.push(rec["@graph"]);
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }
  return null;
}

function parseFlexibleDate(raw: string): Date | null {
  const s = cleanText(raw);
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoDateOnly) {
    const d = new Date(`${isoDateOnly[1]}-${isoDateOnly[2]}-${isoDateOnly[3]}T00:00:00+08:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const zhDate = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(s);
  if (zhDate) {
    const d = new Date(
      `${zhDate[1]}-${zhDate[2]!.padStart(2, "0")}-${zhDate[3]!.padStart(2, "0")}T00:00:00+08:00`,
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function extractBodyDate(html: string): Date | null {
  const timeMatch = /<time\b[^>]*datetime=["']([^"']+)["'][^>]*>/i.exec(html);
  if (timeMatch?.[1]) {
    const d = parseFlexibleDate(timeMatch[1]);
    if (d) return d;
  }
  const sample = stripHtmlTags(html).slice(0, 1200);
  const patterns = [
    /(202[4-9]-\d{2}-\d{2})/,
    /(202[4-9]\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日)/,
    /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+202[4-9])/i,
  ];
  for (const pattern of patterns) {
    const m = pattern.exec(sample);
    if (m?.[1]) {
      const d = parseFlexibleDate(m[1]);
      if (d) return d;
    }
  }
  return null;
}

export function parseKimiChangelogMarkdown(markdown: string): FeedItem[] {
  const cleaned = stripMintlifyPreamble(markdown);
  const lines = cleaned.split("\n");
  const entries: Array<{ title: string; dateStr: string; bodyLines: string[] }> = [];

  let currentDate = "";
  let current: { title: string; dateStr: string; bodyLines: string[] } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    const dateHeaderMatch = /^\*\*(202\d[年\-/.]\d{1,2}(?:[月\-/.]\d{1,2}日?)?[月]?)\*\*\s*$/.exec(trimmed);
    if (dateHeaderMatch) {
      if (current) entries.push(current);
      current = null;
      currentDate = dateHeaderMatch[1]!;
      continue;
    }

    const headingMatch = /^###\s+(.+)$/.exec(trimmed);
    if (headingMatch && currentDate) {
      if (current) entries.push(current);
      const rawTitle = headingMatch[1]!
        .replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/gu, "")
        .trim();
      current = {
        title: cleanText(rawTitle || headingMatch[1]!),
        dateStr: currentDate,
        bodyLines: [],
      };
      continue;
    }

    if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) entries.push(current);

  const monthCounters = new Map<string, number>();
  const items: FeedItem[] = [];

  for (const entry of entries) {
    if (!entry.title) continue;
    const bodyMd = entry.bodyLines.join("\n").trim();

    let baseDate: Date | null = parseFlexibleDate(entry.dateStr);
    if (!baseDate) {
      const ymMatch = /^(202\d)\s*年\s*(\d{1,2})\s*月$/.exec(entry.dateStr);
      if (ymMatch) {
        const year = ymMatch[1]!;
        const month = ymMatch[2]!.padStart(2, "0");
        const explicitDay = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(bodyMd);
        if (explicitDay && explicitDay[1]!.padStart(2, "0") === month) {
          baseDate = new Date(`${year}-${month}-${explicitDay[2]!.padStart(2, "0")}T00:00:00+08:00`);
        } else {
          baseDate = new Date(`${year}-${month}-01T00:00:00+08:00`);
        }
      }
    }
    if (!baseDate || Number.isNaN(baseDate.getTime())) continue;

    const bucketKey = entry.dateStr;
    const orderIdx = monthCounters.get(bucketKey) ?? 0;
    monthCounters.set(bucketKey, orderIdx + 1);
    const publishedAt = new Date(baseDate.getTime() - orderIdx * 60_000);

    const dateTag = entry.dateStr.replace(/[^0-9]/g, "");
    const hash = shortHash(`${entry.dateStr}:${entry.title}`);
    const url = `https://platform.kimi.com/docs/changelog?entry=${dateTag}-${hash}`;
    const summary = truncateSummary(bodyMd.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`>#-]/g, " "), 420);

    items.push({
      title: `Kimi 开放平台：${entry.title}`,
      url,
      publishedAt,
      summary: summary || entry.title,
      contentHtml: markdownToHtml(`### ${entry.title}\n\n${bodyMd}`),
      categories: ["Kimi", "开放平台"],
    });
  }

  return items;
}

export function extractKimiBlogIndexDates(html: string): Map<string, Date> {
  const normalized = html.replace(/\\"/g, "\"");
  const dates = new Map<string, Date>();
  const hrefBeforeDate = /"href"\s*:\s*"(?:\/en)?\/blog\/([a-z0-9][a-z0-9-]+)"[^{}]*?"date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/gi;
  const dateBeforeHref = /"date"\s*:\s*"(\d{4}-\d{2}-\d{2})"[^{}]*?"href"\s*:\s*"(?:\/en)?\/blog\/([a-z0-9][a-z0-9-]+)"/gi;

  for (const match of normalized.matchAll(hrefBeforeDate)) {
    const slug = match[1]!.toLowerCase();
    const parsed = parseFlexibleDate(match[2]!);
    if (parsed && !dates.has(slug)) dates.set(slug, parsed);
  }
  for (const match of normalized.matchAll(dateBeforeHref)) {
    const slug = match[2]!.toLowerCase();
    const parsed = parseFlexibleDate(match[1]!);
    if (parsed && !dates.has(slug)) dates.set(slug, parsed);
  }
  return dates;
}

async function fetchKimiBlogItems(): Promise<FeedItem[]> {
  const html = await fetchText(BLOG_INDEX_URL);
  const indexDates = extractKimiBlogIndexDates(html);
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  const scope = mainMatch?.[1] ?? html;

  const slugs: string[] = [];
  const seen = new Set<string>();
  for (const match of scope.matchAll(/(?:\/en)?\/blog\/([a-z0-9][a-z0-9-]+)/gi)) {
    const slug = match[1]!.toLowerCase();
    if (slug === "rss" || slug === "feed" || seen.has(slug)) continue;
    seen.add(slug);
    slugs.push(slug);
    if (slugs.length >= 12) break;
  }

  const items = await mapWithConcurrency(slugs, 4, async (slug): Promise<FeedItem | null> => {
    let page = await fetchOptionalText(`https://www.kimi.com/blog/${slug}`);
    if (!page.ok) {
      page = await fetchOptionalText(`https://www.kimi.com/en/blog/${slug}`);
    }
    if (!page.ok) return null;

    const publishedAt = indexDates.get(slug) ?? extractJsonLdDate(page.text) ?? extractBodyDate(page.text);
    if (!publishedAt) return null;

    const h1 = (/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(page.text)?.[1] ?? "");
    const cleanH1 = h1 ? stripHtmlTags(h1) : "";
    const docTitle = extractTitle(page.text)
      .replace(/\s*\|\s*(?:Kimi|Moonshot AI|月之暗面).*$/i, "")
      .trim();
    const title = cleanText(docTitle || cleanH1);
    if (!title) return null;

    const { html: contentHtml, text } = extractMainHtml(page.text);
    const metaDesc = extractMetaDescription(page.text);
    const summary = truncateSummary(metaDesc || text || title, 480);

    return {
      title,
      url: page.url,
      publishedAt,
      summary,
      contentHtml: contentHtml || `<p>${cleanText(summary)}</p>`,
      categories: ["Kimi", "研究博客"],
    };
  });

  return items.filter((item): item is FeedItem => item !== null);
}

async function generateKimiItems(): Promise<FeedItem[]> {
  const [blogRes, changelogRes] = await Promise.allSettled([
    fetchKimiBlogItems(),
    fetchText(CHANGELOG_MD_URL).then(parseKimiChangelogMarkdown),
  ]);

  const combined: FeedItem[] = [];
  if (blogRes.status === "fulfilled") combined.push(...blogRes.value);
  if (changelogRes.status === "fulfilled") combined.push(...changelogRes.value);

  if (combined.length === 0) {
    const err = blogRes.status === "rejected" ? blogRes.reason : changelogRes.status === "rejected" ? changelogRes.reason : new Error("No Kimi items parsed");
    throw err;
  }

  return combined
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .slice(0, 20);
}

export const kimiSpec: FeedSpec = {
  id: "kimi",
  fileName: "feed_kimi.xml",
  title: "Kimi 官方博客 & 开放平台动态",
  link: "https://www.kimi.com/blog/",
  description: "月之暗面（Moonshot AI / Kimi）研究博客、K 系列模型发布与开放平台更新日志。",
  language: "zh-CN",
  generate: generateKimiItems,
};
