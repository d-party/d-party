import type { MetadataRoute } from "next";
import { connection } from "next/server";

import { DOC_CHAPTERS, DOCS_PATH, docPath } from "@/components/docs/chapters";
import { SITE_URL } from "@/infrastructure/env";

/** 検索に載せる公開ページ。ルームごとのロビーは載せない。 */
const PUBLIC_PATHS = [
  "/",
  DOCS_PATH,
  ...DOC_CHAPTERS.map((chapter) => docPath(chapter.slug)),
  "/qa",
  "/stats",
  "/donate",
  "/privacy",
];

/** 実行時の `SITE_URL` を使うため、ビルド時に固めずに表示のたびに描く。 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  return PUBLIC_PATHS.map((path) => ({
    url: new URL(path, SITE_URL).toString(),
  }));
}
