import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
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
    <div role="alert" className={wb.error}>
      部分角色卡损坏，已保留原文。请备份后修复 card 字段，再导入角色卡。
      {damaged.data.map(({ id, reason }) => (
        <div key={id}>
          {reason}{" "}
          <button type="button" disabled={download.isPending} onClick={() => download.mutate(id)}>
            下载原文
          </button>
        </div>
      ))}
      {download.error?.message}
    </div>
  );
}
