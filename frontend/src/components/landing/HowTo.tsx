import Link from "next/link";

import { Reveal } from "@/components/motion/Reveal";
import { ArrowIcon } from "@/components/ui/icons";

import { HowToPlayer } from "./HowToPlayer";

/** 「使い方はかんたん」（動画のシークバーのチャプターの形）と、利用マニュアルへのリンク。 */
export function HowTo(): React.JSX.Element {
  return (
    <section id="steps" className="wrap sec" aria-labelledby="steps-title">
      <Reveal className="sec-head">
        <p className="kicker">使い方</p>
        <h2 id="steps-title" className="sec-title">
          使い方はかんたん
        </h2>
      </Reveal>
      <Reveal>
        <HowToPlayer />
      </Reveal>
      <Reveal className="mt-[22px]">
        <Link className="more" href="/docs">
          <span>詳しい使い方を見る</span>
          <ArrowIcon />
        </Link>
      </Reveal>
    </section>
  );
}
