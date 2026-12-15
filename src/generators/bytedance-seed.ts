import {
  cleanText,
  escapeHtml,
  extractMainHtml,
  fetchJson,
  fetchOptionalText,
  mapWithConcurrency,
  truncateSummary,
} from "../http.ts";
import type { FeedItem, FeedSpec } from "../types.ts";

const SEED_LIST_URL =
  "https://seed.bytedance.com/api/get_article_list_v2?article_type=2&count=20&order_desc=true";

interface SeedSubContent {
  Title?: string;
  Abstract?: string;
  TitleKey?: string;
}

interface SeedResearchArea {
  ResearchAreaName?: string;
  ResearchAreaNameZh?: string;
}

interface SeedArticleRecord {
  ArticleMeta?: {
    PublishDate?: number;
    ResearchArea?: SeedResearchArea[];
  };
  ArticleSubContentZh?: SeedSubContent;
  ArticleSubContentEn?: SeedSubContent;
}

interface SeedListResponse {
  sub_article_list?: SeedArticleRecord[];
}

async function generateSeedItems(): Promise<FeedItem[]> {
  const data = await fetchJson<SeedListResponse>(SEED_LIST_URL);
  const records = (data.sub_article_list ?? []).slice(0, 20);

  const items = await mapWithConcurrency(records, 4, async (record): Promise<FeedItem | null> => {
    const meta = record.ArticleMeta;
    const zh = record.ArticleSubContentZh;
    const en = record.ArticleSubContentEn;
    const title = cleanText(zh?.Title || en?.Title || "");
    const titleKey = (zh?.TitleKey || en?.TitleKey || "").trim();
    const publishMs = Number(meta?.PublishDate);
    if (!title || !titleKey || !Number.isFinite(publishMs) || publishMs <= 0) {
      return null;
    }

    const isZh = Boolean(zh?.TitleKey);
    const url = isZh
      ? `https://seed.bytedance.com/zh/blog/${encodeURIComponent(zh!.TitleKey!)}`
      : `https://seed.bytedance.com/en/blog/${encodeURIComponent(en!.TitleKey!)}`;

    const publishedAt = new Date(publishMs);
    const abstract = cleanText(zh?.Abstract || en?.Abstract || "");
    const areas = (meta?.ResearchArea ?? [])
      .map(area => cleanText(area.ResearchAreaNameZh || area.ResearchAreaName || ""))
      .filter(Boolean);

    let contentHtml = abstract ? `<p>${escapeHtml(abstract)}</p>` : "";
    let fullText = abstract;
    try {
      const page = await fetchOptionalText(url);
      if (page.ok && page.text.length > 0) {
        const extracted = extractMainHtml(page.text, 6000);
        if (extracted.text.length >= 200) {
          contentHtml = abstract && !extracted.text.includes(abstract.slice(0, 40))
            ? `<p><strong>${escapeHtml(abstract)}</strong></p>\n${extracted.html}`
            : extracted.html;
          fullText = extracted.text;
        }
      }
    } catch {
      // Keep API abstract when SSR fetch fails
    }

    return {
      title,
      url,
      publishedAt,
      summary: truncateSummary(abstract || fullText || title, 480),
      contentHtml: contentHtml || `<p>${escapeHtml(title)}</p>`,
      categories: ["ByteDance Seed", ...areas],
    };
  });

  return items.filter((item): item is FeedItem => item !== null);
}

export const bytedanceSeedSpec: FeedSpec = {
  id: "bytedance_seed",
  fileName: "feed_bytedance_seed.xml",
  title: "字节跳动 Seed 官方博客",
  link: "https://seed.bytedance.com/zh/blog",
  description: "字节跳动 Seed（豆包大模型团队）官方研究博客、基座模型与多模态技术发布。",
  language: "zh-CN",
  generate: generateSeedItems,
};
