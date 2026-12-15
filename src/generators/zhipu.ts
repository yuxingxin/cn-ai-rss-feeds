import {
  cleanText,
  fetchOptionalText,
  fetchText,
  mapWithConcurrency,
  markdownToHtml,
  shortHash,
  stripHtmlTags,
  truncateSummary,
} from "../http.ts";
import type { FeedItem, FeedSpec } from "../types.ts";

const RELEASES_MD_URL = "https://docs.bigmodel.cn/cn/update/new-releases.md";

function stripMintlifyPreamble(markdown: string): string {
  let text = markdown.replace(/\r\n?/g, "\n");
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---\n", 4);
    if (end !== -1) text = text.slice(end + 5);
  }
  text = text.replace(/^\s*(?:>\s*.*\n)+\s*/m, "");
  return text.trim();
}

function cleanMarkdownTitle(line: string): string {
  return cleanText(
    line
      .replace(/^#+\s*/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`]/g, ""),
  );
}

function normalizeDocLinks(markdown: string): string {
  return markdown.replace(
    /\((https:\/\/docs\.(?:bigmodel\.cn|z\.ai)\/[^\s)]+?)\.md(#[^\s)]*)?\)/g,
    (_m, base: string, hash: string | undefined) => `(${base}${hash ?? ""})`,
  );
}

interface ParsedZhipuEntry {
  item: FeedItem;
  linkedDocMdUrl: string | null;
}

function parseZhipuEntries(markdown: string): ParsedZhipuEntry[] {
  const cleaned = stripMintlifyPreamble(markdown);
  const lines = cleaned.split("\n");
  const blocks: Array<{ date: string; lines: string[] }> = [];
  let current: { date: string; lines: string[] } | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const dateMatch = /^\*\*(\d{4}-\d{2}-\d{2})\*\*\s*$/.exec(trimmed);
    if (dateMatch) {
      if (current) blocks.push(current);
      current = { date: dateMatch[1]!, lines: [] };
      continue;
    }
    if (/^##\s+(?:公告通知|更新日志)\s*$/.test(trimmed)) {
      continue;
    }
    if (current) {
      current.lines.push(rawLine);
    }
  }
  if (current) blocks.push(current);

  const dateCounters = new Map<string, number>();
  const entries: ParsedZhipuEntry[] = [];

  for (const block of blocks) {
    const nonEmpty = block.lines.map(l => l.trim()).filter(Boolean);
    if (nonEmpty.length === 0) continue;

    const title = cleanMarkdownTitle(nonEmpty[0]!);
    if (!title) continue;

    const baseDate = new Date(`${block.date}T00:00:00+08:00`);
    if (Number.isNaN(baseDate.getTime())) continue;

    const idx = dateCounters.get(block.date) ?? 0;
    dateCounters.set(block.date, idx + 1);
    const publishedAt = new Date(baseDate.getTime() - idx * 60_000);

    const rawBodyMd = block.lines.join("\n").trim();
    const linkedMatch = /\((https:\/\/docs\.bigmodel\.cn\/[^\s)#]+?\.md)(?:#[^\s)]*)?\)/.exec(rawBodyMd);
    const linkedDocMdUrl = linkedMatch?.[1] ?? null;

    const bodyMd = normalizeDocLinks(rawBodyMd);
    const bodyText = bodyMd
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`>#-]/g, " ");
    const summary = truncateSummary(bodyText, 480) || title;

    const entryHash = shortHash(`${block.date}:${title}`);
    const url = `https://docs.bigmodel.cn/cn/update/new-releases?entry=${block.date}-${entryHash}`;

    entries.push({
      item: {
        title,
        url,
        publishedAt,
        summary,
        contentHtml: markdownToHtml(bodyMd),
        categories: ["智谱 AI", "GLM"],
      },
      linkedDocMdUrl,
    });
  }

  return entries.slice(0, 20);
}

export function parseZhipuReleasesMarkdown(markdown: string): FeedItem[] {
  return parseZhipuEntries(markdown).map(entry => entry.item);
}

async function generateZhipuItems(): Promise<FeedItem[]> {
  const md = await fetchText(RELEASES_MD_URL);
  const entries = parseZhipuEntries(md);
  const docCache = new Map<string, Promise<string>>();

  const loadLinkedDoc = (docUrl: string): Promise<string> => {
    let pending = docCache.get(docUrl);
    if (!pending) {
      pending = fetchOptionalText(docUrl, { timeoutMs: 8000 })
        .then(res => (res.ok ? stripMintlifyPreamble(res.text).slice(0, 2200) : ""))
        .catch(() => "");
      docCache.set(docUrl, pending);
    }
    return pending;
  };

  return mapWithConcurrency(entries, 4, async ({ item, linkedDocMdUrl }) => {
    const existingPlainLen = stripHtmlTags(item.contentHtml ?? "").length;
    if (existingPlainLen >= 350 || !linkedDocMdUrl) {
      return item;
    }
    const docMd = await loadLinkedDoc(linkedDocMdUrl);
    if (!docMd) {
      return item;
    }
    const docHtml = markdownToHtml(normalizeDocLinks(docMd), 2400);
    return {
      ...item,
      contentHtml: [item.contentHtml, docHtml].filter(Boolean).join("\n"),
    };
  });
}

export const zhipuSpec: FeedSpec = {
  id: "zhipu",
  fileName: "feed_zhipu.xml",
  title: "智谱 AI 官方发布 (GLM)",
  link: "https://docs.bigmodel.cn/cn/update/new-releases",
  description: "智谱 AI（BigModel / Z.ai）GLM 系列模型发布、API 上线与平台能力更新记录。",
  language: "zh-CN",
  generate: generateZhipuItems,
};
