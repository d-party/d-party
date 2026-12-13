import type { Metadata } from "next";
import Link from "next/link";
import { SkipBack } from "lucide-react";

import { cn } from "@d-party/ui";

import { BgGlow } from "@/components/ui/BgGlow";

import styles from "./not-found.module.css";

export const metadata: Metadata = {
  title: "404 Not Found",
  description: "お探しのページは見つかりませんでした。",
  robots: { index: false, follow: true },
};

/** 404。大きな数字と文言と「ホームに戻る」だけを、中央に置く。 */
export default function NotFound(): React.JSX.Element {
  return (
    <>
      {/* ページが短いので、背景の光はページの高さで切る。 */}
      <BgGlow className="bottom-0 h-auto max-h-[960px]" />
      <div className={cn("wrap", styles.nf)}>
        <h1
          className={cn(styles.title, "enter")}
          aria-label="404 Not Found"
          style={{ animationDelay: "0.1s" }}
        >
          <span className={styles.code} aria-hidden="true">
            404
          </span>
          <span className={styles.en}>Not Found</span>
        </h1>
        <p
          className={cn(styles.text, "enter")}
          style={{ animationDelay: "0.22s" }}
        >
          このページは存在していません
        </p>
        <div
          className={cn("btn-row", styles.actions, "enter")}
          style={{ animationDelay: "0.32s" }}
        >
          <Link className={cn("btn btn-pri", styles.home)} href="/">
            <SkipBack aria-hidden="true" strokeWidth={2.1} />
            ホームに戻る
          </Link>
        </div>
      </div>
    </>
  );
}
