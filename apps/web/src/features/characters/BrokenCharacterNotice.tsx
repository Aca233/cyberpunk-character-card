import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Button } from "../../ui/Button";
import { CellFrame } from "../../ui/FrameBox";
import wb from "./workbench.module.css";

export function BrokenCharacterNotice() {
  const damaged = useQuery({ queryKey: ["characters", "damaged"], queryFn: api.damagedCharacters });
  const download = useMutation({
    mutationFn: api.rawCharacter,
    onSuccess: ({ text }, id) => {
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${id}.raw.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
  if (!damaged.data?.length) return null;
  return (
    <div role="alert" className={wb.draftBanner}>
      <CellFrame />
      <p className={wb.draftBannerText}>
        损坏的角色卡已保留。下载原文后，修复并导入其中的 card 数据。
      </p>
      {damaged.data.map(({ id, reason }) => (
        <div key={id} className={wb.shareBannerText}>
          {reason}{" "}
          <Button small disabled={download.isPending} onClick={() => download.mutate(id)}>
            下载原文
          </Button>
        </div>
      ))}
      {download.error?.message}
    </div>
  );
}
