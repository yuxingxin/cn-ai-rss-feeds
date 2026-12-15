import { cleanText, stripHtmlTags, stripInvalidXmlChars, truncateSummary } from "./http.ts";
import type { FeedItem } from "./types.ts";

export interface RssChannelMeta {
  fileName: string;
  title: string;
  link: string;
  description: string;
  language: string;
}

const RAW_BASE = "https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds";

function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapCdata(html: string): string {
  const safe = stripInvalidXmlChars(html).replace(/\]\]>/g, "]]]]><![CDATA[>");
  return `<![CDATA[${safe}]]>`;
}

export function normalizeItemUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  parsed.hash = "";
  parsed.protocol = "https:";
  parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (parsed.port === "443" || parsed.port === "80") parsed.port = "";
  parsed.searchParams.sort();
  let str = parsed.toString();
  if (str.endsWith("/") && parsed.pathname !== "/") str = str.slice(0, -1);
  return str;
}

export function buildRssXml(meta: RssChannelMeta, items: FeedItem[]): string {
  const validItems = items.filter(item => {
    if (!item.title.trim()) return false;
    if (!(item.publishedAt instanceof Date) || Number.isNaN(item.publishedAt.getTime())) return false;
    return normalizeItemUrl(item.url) !== null;
  });

  validItems.sort((a, b) => {
    const diff = b.publishedAt.getTime() - a.publishedAt.getTime();
    if (diff !== 0) return diff;
    return a.url.localeCompare(b.url);
  });

  const seenUrls = new Set<string>();
  const deduped: FeedItem[] = [];
  for (const item of validItems) {
    const key = normalizeItemUrl(item.url)!;
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    deduped.push(item);
  }

  const lastBuildDate = deduped.length > 0 ? deduped[0]!.publishedAt.toUTCString() : new Date(0).toUTCString();
  const selfUrl = `${RAW_BASE}/${meta.fileName}`;

  const itemBlocks = deduped.map(item => {
    const title = cleanText(item.title);
    const link = item.url.trim();
    const guid = (item.guid ?? link).trim();
    const isPermaLink = guid === link && /^https?:\/\//.test(guid);
    const rawSummary = cleanText(item.summary) || (item.contentHtml ? stripHtmlTags(item.contentHtml) : title);
    const summary = truncateSummary(rawSummary, 550);
    const categories = (item.categories ?? [])
      .map(cat => cleanText(cat))
      .filter(Boolean)
      .map(cat => `      <category>${escapeXml(cat)}</category>`);

    const lines = [
      "    <item>",
      `      <title>${escapeXml(title)}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      `      <guid isPermaLink="${isPermaLink ? "true" : "false"}">${escapeXml(guid)}</guid>`,
      `      <pubDate>${escapeXml(item.publishedAt.toUTCString())}</pubDate>`,
      `      <description>${escapeXml(summary)}</description>`,
      ...(item.contentHtml?.trim()
        ? [`      <content:encoded>${wrapCdata(item.contentHtml.trim())}</content:encoded>`]
        : []),
      ...categories,
      "    </item>",
    ];
    return lines.join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(meta.title)}</title>`,
    `    <link>${escapeXml(meta.link)}</link>`,
    `    <description>${escapeXml(meta.description)}</description>`,
    `    <language>${escapeXml(meta.language)}</language>`,
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />`,
    ...itemBlocks,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
