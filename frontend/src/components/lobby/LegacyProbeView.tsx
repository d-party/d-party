"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Download } from "lucide-react";

import { isRoomId, resolveRoom } from "@/infrastructure/lobby";
import {
  CHROME_WEBSTORE_URL,
  LOBBY_SERVICE_NAME,
  type LobbyService,
  lobbyPath,
} from "@/lib/links";

import { MIN_EXTENSION_VERSION, readExtensionField } from "./extension";
import { LobbyNotice, phrases } from "./LobbyNotice";

const POLL_INTERVAL_MS = 1000;
// ロビーで数秒待ってから来るので、合わせて約 30 秒で「見つからない」にする。
const MAX_POLLS = 26;

type Verdict = "checking" | "legacy" | "missing" | "invalid";

function probedService(value: string | null): LobbyService | null {
  return value && Object.hasOwn(MIN_EXTENSION_VERSION, value)
    ? (value as LobbyService)
    : null;
}

/**
 * 確認ページ（`/anime-store/lobby/probe?service=…&room=…`）の client 部分。ロビー
 * （`LobbyView`）が、そのサービスに対応した版の目印（`data-extension-version`）を見られなかった
 * ときに移ってくる。このパスは古い版の拡張機能も対象にしているので、
 *   - 目印がある → 対応した版（ロビーでの返事が遅れただけ）。`?probed=1` を付けてロビーへ戻る
 *   - 判定だけがある → 対応する前の版。更新を促す
 *   - 何も無い → 入っていない。インストールを促す
 * `.chrome_extension_field` はページ（server component）が描く。
 */
export function LegacyProbeView(): React.JSX.Element {
  const searchParams = useSearchParams();
  const service = probedService(searchParams.get("service"));
  const roomParam = searchParams.get("room") ?? "";
  const roomId = isRoomId(roomParam) ? roomParam : null;
  const [verdict, setVerdict] = useState<Verdict>(
    service && roomId ? "checking" : "invalid",
  );

  useEffect(() => {
    if (!service || !roomId) return;
    let cancelled = false;
    // 終了したルームなら、拡張機能の案内より先に「見つかりません」を出す。
    void resolveRoom({ roomId, service }).then((room) => {
      if (cancelled || room) return;
      window.clearInterval(interval);
      setVerdict("invalid");
    });
    let polls = 0;
    const interval = window.setInterval(() => {
      polls += 1;
      const field = document.querySelector<HTMLElement>(
        ".chrome_extension_field",
      );
      const state = readExtensionField(field);
      if (state.version) {
        window.location.replace(`${lobbyPath(roomId, service)}?probed=1`);
      } else if (state.verdict) setVerdict("legacy");
      else if (polls >= MAX_POLLS) setVerdict("missing");
      else return;
      window.clearInterval(interval);
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [service, roomId]);

  // 舞台（LobbyStage）と `.chrome_extension_field` はページ（server component）が描く。
  if (verdict === "invalid" || !service) {
    return (
      <LobbyNotice
        state="notfound"
        title={phrases("ルームが", "見つかりませんでした")}
        text="リンクが正しいか、ルームがまだ有効かをご確認ください。"
      />
    );
  }

  const serviceName = LOBBY_SERVICE_NAME[service];
  if (verdict === "checking") {
    return <LobbyNotice state="checking" caption="拡張機能を確かめています" />;
  }
  return verdict === "legacy" ? (
    <LobbyNotice
      state="outdated"
      title={phrases("拡張機能が", "最新では", "ありません")}
      text={
        <>
          <span className="nw">{serviceName}</span> での同時視聴には{" "}
          <span className="num nw">v{MIN_EXTENSION_VERSION[service]}</span>{" "}
          以降の <span className="nw">d-party</span>{" "}
          が必要です。アップデートしてから、もう一度招待リンクを開いてください。
        </>
      }
      actions={
        <a href={CHROME_WEBSTORE_URL} className="btn btn-pri">
          <Download aria-hidden="true" strokeWidth={2.2} />
          アップデートする
        </a>
      }
    />
  ) : (
    <LobbyNotice
      state="missing"
      title={phrases("拡張機能が", "見つかりませんでした")}
      text={
        <>
          <span className="nw">{serviceName}</span> で同時視聴するには{" "}
          <span className="nw">d-party</span> 拡張機能が必要です。
        </>
      }
      actions={
        <a href={CHROME_WEBSTORE_URL} className="btn btn-pri">
          <Download aria-hidden="true" strokeWidth={2.2} />
          インストールする
        </a>
      }
    />
  );
}
