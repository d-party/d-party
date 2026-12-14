import type { MetadataRoute } from "next";
import { connection } from "next/server";

import { SITE_URL } from "@/infrastructure/env";

/**
 * ロビーは `noindex` のメタで外す。ここで disallow すると、そのメタが読まれなくなる。
 * 実行時の `SITE_URL` を使うため、ビルド時に固めずに表示のたびに描く（`sitemap.ts` も同じ）。
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: new URL("/sitemap.xml", SITE_URL).toString(),
  };
}
