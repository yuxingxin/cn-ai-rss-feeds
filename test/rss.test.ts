import assert from "node:assert/strict";
import test from "node:test";
import { parseDeepSeekNewsDate } from "../src/generators/deepseek.ts";
import { extractKimiBlogIndexDates, parseKimiChangelogMarkdown } from "../src/generators/kimi.ts";
import { parseMinimaxModelsMarkdown } from "../src/generators/minimax.ts";
import { parseZhipuReleasesMarkdown } from "../src/generators/zhipu.ts";
import { foldSameFamilyModels, isDerivativeModelId } from "../src/generators/cn-open-models.ts";
import { buildRssXml } from "../src/rss.ts";

test("buildRssXml produces deterministic RSS 2.0 XML without DOCTYPE/ENTITY", () => {
  const items = [
    {
      title: "Older & <Test> Item",
      url: "https://example.com/posts/1#frag",
      publishedAt: new Date("2026-12-01T00:00:00Z"),
      summary: "Summary 1",
      contentHtml: "<p>Body ]]></p>",
      categories: ["AI"],
    },
    {
      title: "Newer Item",
      url: "https://example.com/posts/2/",
      publishedAt: new Date("2026-12-10T00:00:00Z"),
      summary: "Summary 2",
    },
    {
      title: "Duplicate URL with fragment",
      url: "https://EXAMPLE.com/posts/2",
      publishedAt: new Date("2026-12-09T00:00:00Z"),
      summary: "Should be deduped",
    },
    {
      title: "Invalid date item",
      url: "https://example.com/posts/3",
      publishedAt: new Date("invalid"),
      summary: "Dropped",
    },
  ];

  const xml1 = buildRssXml(
    {
      fileName: "feed_test.xml",
      title: "Test Feed",
      link: "https://example.com",
      description: "Desc",
      language: "zh-CN",
    },
    items,
  );
  const xml2 = buildRssXml(
    {
      fileName: "feed_test.xml",
      title: "Test Feed",
      link: "https://example.com",
      description: "Desc",
      language: "zh-CN",
    },
    items,
  );

  assert.equal(xml1, xml2);
  assert.equal(/<!DOCTYPE|<!ENTITY/i.test(xml1), false);
  assert.match(xml1, /<lastBuildDate>Thu, 10 Dec 2026 00:00:00 GMT<\/lastBuildDate>/);
  assert.match(xml1, /Older &amp; &lt;Test&gt; Item/);
  assert.match(xml1, /\]\]\]\]><!\[CDATA\[>/);
  assert.equal((xml1.match(/<item>/g) ?? []).length, 2);
});

test("parseDeepSeekNewsDate parses YYMMDD news slugs", () => {
  const date = parseDeepSeekNewsDate("news261214");
  assert.ok(date);
  assert.equal(date.toISOString(), "2026-12-13T16:00:00.000Z");
  assert.equal(parseDeepSeekNewsDate("invalid"), null);
});

test("parseZhipuReleasesMarkdown splits bold date headers and avoids duplicate URLs", () => {
  const md = `---
agent: test
---

> ## Documentation Index

## 更新日志

**2026-12-02**

GLM-5.4 模型 API 上线

💬 [**GLM-5.4**](https://docs.bigmodel.cn/cn/guide/models/glm-5.4.md)

* 支持 1M 上下文

**2026-11-23**

GLM-5.4 新一代旗舰模型上线

💬 [**GLM-5.4**](https://docs.bigmodel.cn/cn/guide/models/glm-5.4.md)

* Loop Transformer 架构
`;
  const items = parseZhipuReleasesMarkdown(md);
  assert.equal(items.length, 2);
  assert.equal(items[0]!.title, "GLM-5.4 模型 API 上线");
  assert.equal(items[1]!.title, "GLM-5.4 新一代旗舰模型上线");
  assert.notEqual(items[0]!.url, items[1]!.url);
  assert.match(items[0]!.url, /\?entry=2026-12-02-/);
  assert.doesNotMatch(items[0]!.contentHtml ?? "", /glm-5\.4\.md/);
});

test("parseKimiChangelogMarkdown parses month headers and h3 entries", () => {
  const md = `---
agent: test
---

> ## Index

# 平台新功能发布记录

**2026年11月**

### 🤖 托管智能体新增 GitHub 仓库资源

创建会话时，可以挂载 GitHub 仓库。

### 📦 Batch API 支持 Kimi K3.1 Pro

新增批处理支持。
`;
  const items = parseKimiChangelogMarkdown(md);
  assert.equal(items.length, 2);
  assert.equal(items[0]!.title, "Kimi 开放平台：托管智能体新增 GitHub 仓库资源");
  assert.notEqual(items[0]!.url, items[1]!.url);
  assert.ok(items[0]!.publishedAt.getTime() > items[1]!.publishedAt.getTime());
});

test("extractKimiBlogIndexDates extracts dates from escaped RSC payloads and plain JSON", () => {
  const html = String.raw`
    <script>self.__next_f.push([1,"{\"id\":\"kimi-k2-instruct-0905\",\"href\":\"/en/blog/kimi-k2-instruct-0905\",\"date\":\"2025-09-05\"}"])</script>
    <script type="application/json">{"date":"2026-12-22","href":"/blog/kimi-k3-2-flash"}</script>
  `;
  const dates = extractKimiBlogIndexDates(html);
  assert.equal(dates.get("kimi-k2-instruct-0905")?.toISOString(), "2025-09-04T16:00:00.000Z");
  assert.equal(dates.get("kimi-k3-2-flash")?.toISOString(), "2026-12-21T16:00:00.000Z");
});

test("parseMinimaxModelsMarkdown parses date headings and card entries", () => {
  const md = `---
agent: test
---

> ## Index

## 2026 年 12 月 3 日

> [card] [MiniMax M4](https://www.minimax.cn/blog/m4)
>
> MiniMax 全新开源旗舰模型。
`;
  const items = parseMinimaxModelsMarkdown(md);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.url, "https://www.minimax.cn/blog/m4");
  assert.match(items[0]!.summary, /全新开源旗舰模型/);
});

test("cn-open-models filters derivative quantizations and folds 24h family uploads", () => {
  assert.equal(isDerivativeModelId("openbmb/MiniCPM5-15B-Q4_K_M-GGUF"), true);
  assert.equal(isDerivativeModelId("XiaomiMiMo/MiMo-7B-FP8"), true);
  assert.equal(isDerivativeModelId("inclusionAI/Ling-3.2-flash"), false);

  const folded = foldSameFamilyModels([
    { id: "XiaomiMiMo/MiMo-V2-Base", createdAt: "2026-12-10T02:00:00Z" },
    { id: "XiaomiMiMo/MiMo-V2-Instruct", createdAt: "2026-12-10T04:00:00Z" },
    { id: "XiaomiMiMo/MiMo-V2", createdAt: "2026-12-10T01:00:00Z" },
    { id: "XiaomiMiMo/MiMo-Audio", createdAt: "2026-12-01T01:00:00Z" },
  ]);
  assert.equal(folded.length, 2);
  assert.equal(folded[0]!.primary.id, "XiaomiMiMo/MiMo-V2");
  assert.equal(folded[0]!.siblings.length, 2);
});
