# 国内 AI 模型官方公告 RSS 订阅源 (`cn-ai-rss-feeds`)

为没有原生 RSS 的国内主流大模型官方渠道及开源研究组织自动生成标准 RSS 2.0 XML，通过 GitHub Actions 每 2 小时自动检查并更新 `feeds/`。

## 订阅源列表

| ID | 信源 | 层级 | 采集来源 | RSS Feed URL |
| --- | --- | --- | --- | --- |
| `deepseek` | DeepSeek 官方动态 | T1 | `api-docs.deepseek.com/sitemap.xml` + 官方公告正文 | `https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds/feed_deepseek.xml` |
| `kimi` | Kimi 官方博客 & 开放平台动态 | T1 | `kimi.com/blog` + `platform.kimi.com/docs/changelog.md` | `https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds/feed_kimi.xml` |
| `zhipu` | 智谱 AI 官方发布 (GLM) | T1 | `docs.bigmodel.cn/cn/update/new-releases.md` | `https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds/feed_zhipu.xml` |
| `minimax` | MiniMax 官方动态 | T1 | `minimax.cn/sitemap.xml` (`/news`, `/blog`) + 开放平台模型发布记录 | `https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds/feed_minimax.xml` |
| `bytedance_seed` | 字节跳动 Seed 官方博客 | T1 | `seed.bytedance.com` 官方博客接口 + SSR 正文 | `https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds/feed_bytedance_seed.xml` |
| `cn_open_models` | 国内开源模型首发聚合 | T2 | 小米 MiMo / 美团 LongCat / 蚂蚁 InclusionAI / 书生 InternLM / 面壁 OpenBMB / 智源 BAAI / 腾讯混元 / 阶跃星辰 StepFun（GitHub + Hugging Face 官方组织） | `https://raw.githubusercontent.com/yuxingxin/cn-ai-rss-feeds/main/feeds/feed_cn_open_models.xml` |

## 本地运行与测试

需要 Node.js >= 24（零外部依赖，直接运行原生 TypeScript）：

```bash
# 运行单元测试
npm test

# 生成全部 RSS（或使用 --only=deepseek,kimi 指定单个源）
npm run generate
```
