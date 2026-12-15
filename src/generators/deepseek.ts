import {
  cleanText,
  extractMainHtml,
  extractMetaDescription,
  extractTitle,
  fetchOptionalText,
  fetchText,
  mapWithConcurrency,
  stripHtmlTags,
  truncateSummary,
} from "../http.ts";
import type { FeedItem, FeedSpec } from "../types.ts";

const SITEMAP_URL = "https://api-docs.deepseek.com/sitemap.xml";

export function parseDeepSeekNewsDate(slug: string): Date | null {
  const match = /^news(\d{2})(\d{2})(\d{2})$/.exec(slug);
  if (!match) return null;
  const [, yy, mm, dd] = match;
  const date = new Date(`20${yy}-${mm}-${dd}T00:00:00+08:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function extractH1(html: string): string {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return match?.[1] ? stripHtmlTags(match[1]) : "";
}

async function generateDeepSeekItems(): Promise<FeedItem[]> {
  const sitemapXml = await fetchText(SITEMAP_URL);
  const slugs = new Set<string>();
  for (const match of sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const loc = match[1]?.trim() ?? "";
    const newsMatch = /^https:\/\/api-docs\.deepseek\.com\/(?:zh-cn\/)?news\/(news\d{6})\/?$/.exec(loc);
    if (newsMatch?.[1]) {
      slugs.add(newsMatch[1]);
    }
  }

  const sortedSlugs = [...slugs]
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 15);

  const items = await mapWithConcurrency(sortedSlugs, 4, async (slug): Promise<FeedItem | null> => {
    const publishedAt = parseDeepSeekNewsDate(slug);
    if (!publishedAt) return null;

    const zhUrl = `https://api-docs.deepseek.com/zh-cn/news/${slug}/`;
    const enUrl = `https://api-docs.deepseek.com/news/${slug}/`;
    let page = await fetchOptionalText(zhUrl);
    if (!page.ok) {
      page = await fetchOptionalText(enUrl);
    }
    if (!page.ok) return null;

    const h1 = extractH1(page.text);
    const docTitle = extractTitle(page.text).replace(/\s*\|\s*DeepSeek API Docs$/i, "");
    const title = cleanText(h1 || docTitle);
    if (!title) return null;

    const { html, text } = extractMainHtml(page.text);
    const metaDesc = extractMetaDescription(page.text);
    const summary = truncateSummary(metaDesc || text || title, 480);

    return {
      title,
      url: page.url,
      publishedAt,
      summary,
      contentHtml: html || `<p>${cleanText(summary)}</p>`,
      categories: ["DeepSeek", "官方公告"],
    };
  });

  return items.filter((item): item is FeedItem => item !== null);
}

export const deepseekSpec: FeedSpec = {
  id: "deepseek",
  fileName: "feed_deepseek.xml",
  title: "DeepSeek 官方动态",
  link: "https://api-docs.deepseek.com/zh-cn/updates/",
  description: "DeepSeek（深度求索）官方模型发布、技术报告与 API 重大更新公告。",
  language: "zh-CN",
  generate: generateDeepSeekItems,
};
