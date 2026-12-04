import { useEffect, useState } from "react";
import { loadAssetIndex } from "../../assets";
import { Portrait, type PortraitSize } from "../../ui/Portrait";
import { Avatar } from "../story/Phone";
import { NpcPortrait } from "../story/Profile";
import styles from "./portrait-gallery.module.css";

/** 临时验收页：把所有档位和每一级回退并排摆出来，迁移完删掉 */
const SIZES: PortraitSize[] = ["xs", "sm", "md", "lg", "xl", "hero"];

const SIZE_LABEL: Record<PortraitSize, string> = {
  xs: "24×32",
  sm: "30×40",
  md: "42×56",
  lg: "56×75",
  xl: "76×101",
  hero: "116×155",
};

export function PortraitGallery() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void loadAssetIndex().then(() => setReady(true));
  }, []);
  if (!ready) return <p className={styles.note}>载入素材索引…</p>;

  return (
    <div className={styles.page}>
      <h1>Portrait 档位与回退链验收</h1>

      <section>
        <h2>1. 六档尺寸（全部 3:4，写实立绘）</h2>
        <div className={styles.row}>
          {SIZES.map((size) => (
            <figure key={size}>
              <Portrait assetId="portrait.generated.judy" name="朱迪" size={size} />
              <figcaption>
                {size}
                <br />
                {SIZE_LABEL[size]}
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section>
        <h2>2. 三级回退链（头像只用写实立绘）</h2>
        <div className={styles.row}>
          <figure>
            <Portrait assetId="portrait.generated.judy" name="朱迪" size="lg" />
            <figcaption>级 2：独立发布写实立绘</figcaption>
          </figure>
          <figure>
            <Portrait assetId="portrait.generated.wakako" name="和歌子" size="lg" />
            <figcaption>级 2：另一张立绘</figcaption>
          </figure>
          <figure>
            <Portrait name="自建角色" size="lg" />
            <figcaption>级 3：首字占位</figcaption>
          </figure>
          <figure>
            <Portrait assetId="portrait.generated.v" name="瓦莱丽" size="lg" />
            <figcaption>级 2：主角立绘</figcaption>
          </figure>
        </div>
      </section>

      <section>
        <h2>3. 状态与修饰</h2>
        <div className={styles.row}>
          <figure>
            <Portrait assetId="portrait.generated.judy" name="朱迪" size="lg" dead />
            <figcaption>已故</figcaption>
          </figure>
          <figure>
            <Portrait assetId="portrait.generated.judy" name="朱迪" size="lg" present />
            <figcaption>在场标记</figcaption>
          </figure>
          <figure>
            <Portrait assetId="portrait.generated.judy" name="朱迪" size="lg" scan />
            <figcaption>扫描线</figcaption>
          </figure>
          <figure>
            <Portrait
              assetId="portrait.generated.judy"
              name="朱迪"
              size="lg"
              line="var(--cp-danger)"
            />
            <figcaption>危险色边框</figcaption>
          </figure>
          <figure>
            <Portrait assetId="portrait.generated.judy" name="朱迪" size="lg" onOpen={() => {}} />
            <figcaption>可点开</figcaption>
          </figure>
        </div>
      </section>

      <section>
        <h2>4. 坏图降级（应落到首字，不留空白、不裁切）</h2>
        <div className={styles.row}>
          <figure>
            <Portrait assetId={"portrait.generated.nope" as never} name="缺图" size="lg" />
            <figcaption>assetId 不存在</figcaption>
          </figure>
          <figure>
            <Portrait name="无立绘" size="lg" />
            <figcaption>本来就没有</figcaption>
          </figure>
        </div>
      </section>

      <section>
        <h2>5. 深色底对比（对照真实面板底色）</h2>
        <div className={styles.row} data-bg="deep">
          {SIZES.map((size) => (
            <Portrait key={size} assetId="portrait.generated.viktor" name="维克多" size={size} />
          ))}
        </div>
      </section>

      <section>
        <h2>6. story 系迁移后的实际组件</h2>
        <div className={styles.row}>
          <figure>
            <Avatar npc="judy" name="朱迪" dead={false} />
            <figcaption>Phone Avatar（md）</figcaption>
          </figure>
          <figure>
            <Avatar npc="judy" name="朱迪" dead={false} size="sm" scan />
            <figcaption>Phone Avatar（sm + 扫描线）</figcaption>
          </figure>
          <figure>
            <Avatar npc="judy" name="朱迪" dead present />
            <figcaption>Phone Avatar（在场）</figcaption>
          </figure>
          <figure>
            <Avatar npc="judy" name="朱迪" dead />
            <figcaption>Phone Avatar（已故）</figcaption>
          </figure>
          <figure>
            <Avatar npc="不存在的id" name="无名氏" dead={false} />
            <figcaption>Phone Avatar（无立绘→首字）</figcaption>
          </figure>
        </div>
        <div className={styles.row}>
          <figure>
            <NpcPortrait npc={{ id: "judy", name: "朱迪", met: true, alive: true }} />
            <figcaption>NpcPortrait（lg，档案浮层）</figcaption>
          </figure>
          <figure>
            <NpcPortrait
              npc={{ id: "judy", name: "朱迪", met: true, alive: true }}
              size="md"
              line="var(--banner-line)"
            />
            <figcaption>NpcPortrait（md，档案横幅）</figcaption>
          </figure>
          <figure>
            <NpcPortrait npc={{ id: "judy", name: "朱迪", met: false, alive: true }} size="md" />
            <figcaption>NpcPortrait（未照面，不再是问号卡）</figcaption>
          </figure>
          <figure>
            <NpcPortrait npc={{ id: "judy", name: "朱迪", met: true, alive: false }} size="md" />
            <figcaption>NpcPortrait（已故）</figcaption>
          </figure>
        </div>
      </section>
    </div>
  );
}
