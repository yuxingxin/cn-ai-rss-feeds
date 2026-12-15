import { createHash } from "node:crypto";

const USER_AGENT =
  "Mozilla/5.0 (compatible; cn-ai-rss-feeds/1.0; +https://github.com/yuxingxin/cn-ai-rss-feeds)";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
};

export interface FetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export async function fetchResponse(url: string, options: FetchOptions = {}): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.8",
    ...options.headers,
  };
  if (url.startsWith("https://api.github.com/") && process.env.GITHUB_TOKEN && !headers.Authorization) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 500 && attempt === 0) {
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Failed to fetch ${url}`);
}

export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const response = await fetchResponse(url, options);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

export async function fetchOptionalText(url: string, options: FetchOptions = {}): Promise<{ ok: boolean; status: number; url: string; text: string }> {
  const response = await fetchResponse(url, options);
  const text = await response.text();
  return { ok: response.ok, status: response.status, url: response.url, text };
}

export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const text = await fetchText(url, {
    ...options,
    headers: { Accept: "application/json", ...options.headers },
  });
  return JSON.parse(text) as T;
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

export function stripInvalidXmlChars(input: string): string {
  // Strip XML 1.0 disallowed control characters and zero-width markers.
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

export function cleanText(input: string): string {
  return stripInvalidXmlChars(decodeHtmlEntities(input))
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripHtmlTags(html: string): string {
  return cleanText(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
}

export function escapeHtml(input: string): string {
  return stripInvalidXmlChars(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 8);
}

export function truncateSummary(input: string, maxChars = 480): string {
  const normalized = cleanText(input);
  if (normalized.length <= maxChars) return normalized;
  const head = normalized.slice(0, maxChars - 1);
  const brk = Math.max(head.lastIndexOf("。"), head.lastIndexOf(" "), head.lastIndexOf("."));
  return `${(brk > maxChars * 0.65 ? head.slice(0, brk + 1) : head).trim()}…`;
}

export function extractTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match?.[1] ? cleanText(match[1]) : "";
}

export function extractMetaDescription(html: string): string {
  const patterns = [
    /<meta\b[^>]*\bproperty\s*=\s*["']og:description["'][^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*>/i,
    /<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bproperty\s*=\s*["']og:description["'][^>]*>/i,
    /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*>/i,
    /<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']description["'][^>]*>/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      const cleaned = cleanText(match[1]);
      if (cleaned) return cleaned;
    }
  }
  return "";
}

function extractBalancedTag(html: string, tag: "article" | "main"): string | null {
  const regex = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, "gi");
  let depth = 0;
  let start = -1;
  let best = "";
  for (const match of html.matchAll(regex)) {
    const isClose = Boolean(match[1]);
    const index = match.index ?? 0;
    const endIndex = index + match[0].length;
    if (!isClose) {
      if (depth === 0) start = endIndex;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const candidate = html.slice(start, index);
        if (candidate.length > best.length) best = candidate;
        start = -1;
      }
    }
  }
  return best || null;
}

export function extractMainHtml(html: string, maxChars = 6000): { html: string; text: string } {
  const fragment =
    extractBalancedTag(html, "article") ??
    extractBalancedTag(html, "main") ??
    (/<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html);

  const stripped = fragment
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|nav|header|footer|aside|form|button|dialog)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const withBlocks = stripped
    .replace(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
      const line = stripHtmlTags(inner);
      return line ? `\n## ${line}\n` : "\n";
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
      const line = stripHtmlTags(inner);
      return line ? `\n- ${line}\n` : "\n";
    })
    .replace(/<\/?(?:p|div|tr|section|article|br|blockquote|pre)\b[^>]*>/gi, "\n");

  const rawLines = decodeHtmlEntities(stripInvalidXmlChars(withBlocks).replace(/<[^>]+>/g, " "))
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(line => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(line => line.length > 0 && line !== "-");

  const deduped: string[] = [];
  for (const line of rawLines) {
    if (deduped.at(-1) !== line) deduped.push(line);
  }

  let plain = deduped.join("\n");
  if (plain.length > maxChars) {
    plain = `${plain.slice(0, maxChars - 1).trim()}…`;
  }

  const htmlParts: string[] = [];
  let inList = false;
  for (const line of plain.split("\n")) {
    if (line.startsWith("- ")) {
      if (!inList) {
        htmlParts.push("<ul>");
        inList = true;
      }
      htmlParts.push(`<li>${escapeHtml(line.slice(2))}</li>`);
    } else {
      if (inList) {
        htmlParts.push("</ul>");
        inList = false;
      }
      if (line.startsWith("## ")) {
        htmlParts.push(`<h3>${escapeHtml(line.slice(3))}</h3>`);
      } else {
        htmlParts.push(`<p>${escapeHtml(line)}</p>`);
      }
    }
  }
  if (inList) htmlParts.push("</ul>");

  const plainReadable = plain.replace(/^##\s+/gm, "").replace(/^-\s+/gm, "• ");
  return { html: htmlParts.join("\n"), text: plainReadable };
}

function renderInlineMarkdown(text: string): string {
  const placeholders: string[] = [];
  let working = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => {
    const token = `__LINK_${placeholders.length}__`;
    placeholders.push(`<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`);
    return token;
  });
  working = escapeHtml(working)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  for (let i = 0; i < placeholders.length; i++) {
    working = working.replace(`__LINK_${i}__`, placeholders[i]!);
  }
  return working;
}

export function markdownToHtml(markdown: string, maxChars = 6000): string {
  const trimmed = stripInvalidXmlChars(markdown).trim().slice(0, maxChars);
  const lines = trimmed.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inList = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      const level = Math.min(4, Math.max(2, headingMatch[1]!.length));
      out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2]!)}</h${level}>`);
      continue;
    }
    const listMatch = /^[-*]\s+(.+)$/.exec(line);
    if (listMatch) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${renderInlineMarkdown(listMatch[1]!)}</li>`);
      continue;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    const quoteMatch = /^>\s+(.+)$/.exec(line);
    if (quoteMatch) {
      out.push(`<blockquote><p>${renderInlineMarkdown(quoteMatch[1]!)}</p></blockquote>`);
    } else {
      out.push(`<p>${renderInlineMarkdown(line)}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("\n");
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}
