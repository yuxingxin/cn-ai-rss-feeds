export interface FeedItem {
  title: string;
  url: string;
  publishedAt: Date;
  summary: string;
  contentHtml?: string;
  categories?: string[];
  guid?: string;
}

export interface FeedSpec {
  id: string;
  fileName: string;
  title: string;
  link: string;
  description: string;
  language: string;
  generate: () => Promise<FeedItem[]>;
}
