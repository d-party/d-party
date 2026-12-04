import Link from "next/link";

import { APP_VERSION } from "@/infrastructure/env";
import { GITHUB_ORG_URL, GITHUB_RELEASES_URL } from "@/lib/links";

export function Footer(): React.JSX.Element {
  return (
    <footer className="mt-auto border-t border-border bg-card py-6">
      <div className="mx-auto max-w-6xl px-4 text-center text-sm text-muted-foreground">
        <p>
          d-party — dアニメストア・DMM TV でウォッチパーティー ·{" "}
          <a
            className="underline-offset-4 hover:underline"
            href={GITHUB_ORG_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            GitHub
          </a>{" "}
          ·{" "}
          <Link href="/docs" className="underline-offset-4 hover:underline">
            利用マニュアル
          </Link>{" "}
          ·{" "}
          <Link
            href="/privacy"
            className="underline-offset-4 hover:underline"
          >
            プライバシーポリシー
          </Link>
        </p>
        <p className="mt-1">
          © {new Date().getFullYear()} d-party
          {APP_VERSION && (
            <>
              {" "}
              ·{" "}
              <a
                className="underline-offset-4 hover:underline"
                href={`${GITHUB_RELEASES_URL}/tag/v${APP_VERSION}`}
                target="_blank"
                rel="noreferrer noopener"
              >
                v{APP_VERSION}
              </a>
            </>
          )}
        </p>
      </div>
    </footer>
  );
}
