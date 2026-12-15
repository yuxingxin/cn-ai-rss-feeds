import {
  cleanText,
  escapeHtml,
  fetchJson,
  fetchOptionalText,
  mapWithConcurrency,
  markdownToHtml,
  truncateSummary,
} from "../http.ts";
import type { FeedItem, FeedSpec } from "../types.ts";

interface OrgSource {
  label: string;
  gh: string;
  hf: string;
}

const ORGS: OrgSource[] = [
  { label: "小米 MiMo", gh: "XiaomiMiMo", hf: "XiaomiMiMo" },
  { label: "美团 LongCat", gh: "meituan-longcat", hf: "meituan-longcat" },
  { label: "蚂蚁百灵 InclusionAI", gh: "inclusionAI", hf: "inclusionAI" },
  { label: "书生 InternLM", gh: "InternLM", hf: "internlm" },
  { label: "面壁智能 OpenBMB", gh: "OpenBMB", hf: "openbmb" },
  { label: "智源研究院 BAAI", gh: "FlagOpen", hf: "BAAI" },
  { label: "腾讯混元", gh: "Tencent-Hunyuan", hf: "tencent" },
  { label: "阶跃星辰 StepFun", gh: "stepfun-ai", hf: "stepfun-ai" },
];

const MAX_AGE_MS = 180 * 24 * 3600 * 1000;
const FAMILY_FOLD_WINDOW_MS = 24 * 3600 * 1000;

const DERIVATIVE_SUFFIX_REGEX =
  /(?:^|[-_.])(gguf|awq|gptq|fp8|fp4|int4|int8|bnb|mlx|exl2|nvfp4|w4a16|w8a8|q[2-8]_[a-z0-9_]+|onnx|rkllm|lora|adapter|mxfp4|bf16)(?:$|[-_.])/i;

const VARIANT_TAIL_REGEX =
  /[-_](?:base|instruct|chat|preview|it|sft|rl|thinking|distill|lite|mini|flash|pro|turbo|coder|vl|reasoner|realtime|asr|tts|gen|\d+(?:\.\d+)?b|a\d+(?:\.\d+)?b)$/i;

export interface HfModelSummary {
  id: string;
  createdAt: string;
  private?: boolean;
  tags?: string[];
  likes?: number;
  downloads?: number;
}

interface GhRepoSummary {
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  fork: boolean;
  archived?: boolean;
  created_at: string;
  default_branch?: string;
  stargazers_count?: number;
  topics?: string[];
}

export function isDerivativeModelId(modelId: string): boolean {
  const repoName = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
  return DERIVATIVE_SUFFIX_REGEX.test(repoName);
}

export function modelFamilyKey(modelId: string): string {
  const [author, ...rest] = modelId.split("/");
  let name = rest.join("/").toLowerCase();
  while (VARIANT_TAIL_REGEX.test(name)) {
    name = name.replace(VARIANT_TAIL_REGEX, "");
  }
  return `${(author ?? "").toLowerCase()}:${name || rest.join("/").toLowerCase()}`;
}

export interface FoldedHfModel {
  primary: HfModelSummary;
  siblings: HfModelSummary[];
}

export function foldSameFamilyModels(models: HfModelSummary[]): FoldedHfModel[] {
  const sorted = [...models].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const groups: Array<{ family: string; latestMs: number; items: HfModelSummary[] }> = [];

  for (const model of sorted) {
    const createdMs = new Date(model.createdAt).getTime();
    if (!Number.isFinite(createdMs)) continue;
    const family = modelFamilyKey(model.id);
    const existing = groups.find(
      g => g.family === family && Math.abs(g.latestMs - createdMs) <= FAMILY_FOLD_WINDOW_MS,
    );
    if (existing) {
      existing.items.push(model);
    } else {
      groups.push({ family, latestMs: createdMs, items: [model] });
    }
  }

  return groups.map(group => {
    const byPriority = [...group.items].sort((a, b) => {
      const aLen = a.id.length;
      const bLen = b.id.length;
      if (aLen !== bLen) return aLen - bLen;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    const [primary, ...siblings] = byPriority;
    return { primary: primary!, siblings };
  });
}

function stripYamlFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---\n", 4);
    if (end !== -1) return normalized.slice(end + 5).trim();
  }
  return normalized.trim();
}

async function fetchModelCardPreview(modelId: string): Promise<string> {
  try {
    const res = await fetchOptionalText(`https://huggingface.co/${modelId}/raw/main/README.md`, {
      timeoutMs: 8000,
    });
    if (!res.ok) return "";
    return stripYamlFrontmatter(res.text).slice(0, 3200);
  } catch {
    return "";
  }
}

async function fetchGitHubReadmePreview(fullName: string, branch = "main"): Promise<string> {
  for (const candidate of ["README.md", "README_zh.md", "readme.md"]) {
    try {
      const res = await fetchOptionalText(
        `https://raw.githubusercontent.com/${fullName}/${branch}/${candidate}`,
        { timeoutMs: 8000 },
      );
      if (res.ok && res.text.trim().length > 0) {
        return res.text.trim().slice(0, 3200);
      }
    } catch {
      // Try next README candidate
    }
  }
  return "";
}

async function collectOrgItems(org: OrgSource, cutoffMs: number): Promise<FeedItem[]> {
  const [hfRes, ghRes] = await Promise.allSettled([
    fetchJson<HfModelSummary[]>(
      `https://huggingface.co/api/models?author=${encodeURIComponent(org.hf)}&sort=createdAt&direction=-1&limit=15`,
    ),
    fetchJson<GhRepoSummary[]>(
      `https://api.github.com/orgs/${encodeURIComponent(org.gh)}/repos?sort=created&direction=desc&per_page=8`,
    ),
  ]);

  const items: FeedItem[] = [];

  if (hfRes.status === "fulfilled" && Array.isArray(hfRes.value)) {
    const eligible = hfRes.value.filter(model => {
      if (model.private) return false;
      if (isDerivativeModelId(model.id)) return false;
      const ms = new Date(model.createdAt).getTime();
      return Number.isFinite(ms) && ms >= cutoffMs;
    });
    const folded = foldSameFamilyModels(eligible).slice(0, 5);

    const hfItems = await mapWithConcurrency(folded, 3, async ({ primary, siblings }): Promise<FeedItem> => {
      const modelName = primary.id.includes("/") ? primary.id.split("/").slice(1).join("/") : primary.id;
      const url = `https://huggingface.co/${primary.id}`;
      const readme = await fetchModelCardPreview(primary.id);
      const siblingListHtml = siblings.length
        ? `<p>同系列同步发布：${siblings.map(s => `<a href="https://huggingface.co/${escapeHtml(s.id)}">${escapeHtml(s.id.split("/").slice(1).join("/"))}</a>`).join("、")}</p>`
        : "";
      const readmePlain = cleanText(readme.replace(/[#*`>\[\]()]/g, " "));
      const summary = truncateSummary(
        `${org.label} 在 Hugging Face 开源发布 ${modelName}${siblings.length ? `（含 ${siblings.length + 1} 个同系列版本）` : ""}。${readmePlain}`,
        480,
      );
      const contentHtml = [
        `<p><strong>${escapeHtml(org.label)}</strong> 在 Hugging Face 发布了开源模型 <code>${escapeHtml(primary.id)}</code>。</p>`,
        siblingListHtml,
        readme ? markdownToHtml(readme, 3200) : "",
      ].filter(Boolean).join("\n");

      return {
        title: `[${org.label}] 开源模型发布：${modelName}`,
        url,
        publishedAt: new Date(primary.createdAt),
        summary,
        contentHtml,
        categories: ["国内开源模型", org.label, "Hugging Face"],
      };
    });

    items.push(...hfItems);
  }

  if (ghRes.status === "fulfilled" && Array.isArray(ghRes.value)) {
    const eligibleRepos = ghRes.value
      .filter(repo => {
        if (repo.fork || repo.archived || repo.name.startsWith(".")) return false;
        const ms = new Date(repo.created_at).getTime();
        return Number.isFinite(ms) && ms >= cutoffMs;
      })
      .slice(0, 4);

    const ghItems = await mapWithConcurrency(eligibleRepos, 3, async (repo): Promise<FeedItem> => {
      const readme = await fetchGitHubReadmePreview(repo.full_name, repo.default_branch ?? "main");
      const desc = cleanText(repo.description ?? "");
      const readmePlain = cleanText(readme.replace(/[#*`>\[\]()]/g, " "));
      const summary = truncateSummary(
        desc ? `${desc}。${readmePlain}` : `${org.label} 新建开源仓库 ${repo.full_name}。${readmePlain}`,
        480,
      );
      const contentHtml = [
        `<p><strong>${escapeHtml(org.label)}</strong> 在 GitHub 发布了开源项目 <a href="${escapeHtml(repo.html_url)}">${escapeHtml(repo.full_name)}</a>${desc ? `：${escapeHtml(desc)}` : ""}。</p>`,
        readme ? markdownToHtml(readme, 3200) : "",
      ].filter(Boolean).join("\n");

      return {
        title: `[${org.label}] 开源项目：${repo.name}`,
        url: repo.html_url,
        publishedAt: new Date(repo.created_at),
        summary,
        contentHtml,
        categories: ["国内开源模型", org.label, "GitHub"],
      };
    });

    items.push(...ghItems);
  }

  return items;
}

async function generateCnOpenModelsItems(): Promise<FeedItem[]> {
  const cutoffMs = Date.now() - MAX_AGE_MS;
  const perOrg = await mapWithConcurrency(ORGS, 2, org => collectOrgItems(org, cutoffMs));
  const combined = perOrg.flat();

  return combined
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .slice(0, 30);
}

export const cnOpenModelsSpec: FeedSpec = {
  id: "cn_open_models",
  fileName: "feed_cn_open_models.xml",
  title: "国内开源模型首发聚合",
  link: "https://github.com/yuxingxin/cn-ai-rss-feeds",
  description: "聚合小米 MiMo、美团 LongCat、蚂蚁百灵 InclusionAI、书生 InternLM、面壁 OpenBMB、智源 BAAI、腾讯混元、阶跃星辰 StepFun 官方 GitHub 与 Hugging Face 首发动态。",
  language: "zh-CN",
  generate: generateCnOpenModelsItems,
};
