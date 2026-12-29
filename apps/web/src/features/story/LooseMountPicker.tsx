import { cyberwareRules, type PlayerAction } from "@cp/core";
import { useMemo, useState } from "react";
import { Button } from "../../ui/Button";
import type { View } from "./view";

type LoosePart = View["cyberwareParts"][number];
type RigInstallAction = Extract<PlayerAction, { type: "cyberwareRigInstall" }>;

function mountChoices(rig: cyberwareRules.BodyRig, part: LoosePart) {
  const { archetypeId, mountId, allowedNodes } = part;
  if (!archetypeId || !mountId || part.condition !== "intact" || part.location !== null) return [];
  const arch = cyberwareRules.archetypeOf(archetypeId);
  if (!arch) return [];
  // 换壳由手术建立 chassis_frame，人类躯干尚无此挂点。
  const isChassis = Boolean(arch.fbcChassis && arch.fbcChassis !== "human");
  if (isChassis && mountId !== "chassis_frame") return [];
  const nodeIds = isChassis
    ? ["torso"]
    : allowedNodes.includes("*")
      ? Object.keys(rig.nodes).filter((id) => rig.nodes[id]?.mounts[mountId])
      : [...new Set(allowedNodes)];
  return nodeIds.flatMap((nodeId) => {
    const node = rig.nodes[nodeId];
    if (!node) return [];
    const mount = node.mounts[mountId];
    const preview = cyberwareRules.previewInstallOnRig(rig, {
      modelId: part.model,
      archetypeId,
      nodeId,
      mountId,
      allowedNodes,
      volumeCost: part.volumeCost,
    });
    return [
      {
        nodeId,
        label: isChassis ? "FBC 全身换壳" : `${node.label} · ${mount?.label ?? "缺少挂点"}`,
        modular: !isChassis && preview.surgeryTier === "modular",
        empty: !mount?.installedItemIds.length,
        preview,
      },
    ];
  });
}

/** 自带实物只装入可用空间，不自动拆换现有义体。终端与诊所共用同一份试装结果。 */
export function LooseMountPicker({
  view,
  part,
  servicePrice,
  disabled = false,
  onInstall,
}: {
  readonly view: View;
  readonly part: LoosePart;
  readonly servicePrice?: number | undefined;
  readonly disabled?: boolean;
  readonly onInstall: (action: RigInstallAction) => void | Promise<void>;
}) {
  const { rig } = view.bodyRig;
  const doc = view.ripperdoc;
  const [selected, setSelected] = useState<string>();
  const choices = useMemo(() => mountChoices(rig, part), [rig, part]);
  if (part.condition !== "intact") {
    return (
      <small>{part.condition === "scrapped" ? "已报废，无法安装" : "零件损坏，须先维修"}</small>
    );
  }
  if (part.location !== null) return <small>零件不在身上，须先取回</small>;
  const legal = choices.filter((choice) => choice.preview.canInstall);
  const available = doc ? legal : legal.filter((choice) => choice.modular);
  const candidates = available.length ? available : legal;
  const target =
    candidates.find((choice) => choice.nodeId === selected) ??
    candidates.find((choice) => choice.empty) ??
    candidates[0];
  if (!target) {
    const [nodeId] = part.allowedNodes;
    const hint =
      nodeId && part.mountId
        ? cyberwareRules.findMountCatalogEntry(nodeId, part.mountId)?.mount.spawnedHint
        : undefined;
    return <small>{choices[0]?.preview.reason ?? hint ?? "当前身体没有适配挂点"}</small>;
  }
  const needsClinic = !target.modular && !doc;
  const paidFee = !target.modular && doc && servicePrice !== undefined ? servicePrice : 0;
  const shortFunds = paidFee > view.money.eddies;
  const install = () => {
    if (disabled || needsClinic || shortFunds) return;
    void onInstall({
      type: "cyberwareRigInstall",
      ...(!target.modular && doc ? { doc: doc.id } : {}),
      part: part.id,
      modelId: part.model,
      nodeId: target.nodeId,
      mountId: target.preview.mountId,
      disposition: "keep",
    });
  };
  return (
    <>
      {choices.length > 1 ? (
        <select
          aria-label={`选择「${part.name}」安装部位`}
          style={{
            maxWidth: "100%",
            minWidth: 0,
            padding: "4px 6px",
            fontFamily: "var(--font-ui)",
            background: "var(--cp-bg)",
            color: "var(--cp-cyan)",
            border: "1px solid var(--cp-line-subtle)",
          }}
          value={target.nodeId}
          disabled={disabled}
          onChange={(event) => setSelected(event.target.value)}
        >
          {choices.map((choice) => (
            <option
              key={choice.nodeId}
              value={choice.nodeId}
              disabled={!candidates.includes(choice)}
              title={choice.preview.reason}
            >
              {choice.label}
              {!choice.preview.canInstall
                ? "（不可装）"
                : !doc && !choice.modular
                  ? "（须到诊所）"
                  : ""}
            </option>
          ))}
        </select>
      ) : (
        <small>{target.label}</small>
      )}
      {target.preview.light === "yellow" && <small>{target.preview.reason}</small>}
      {needsClinic ? (
        <small>外科件须在义体诊所装回</small>
      ) : (
        <Button
          small
          primary
          disabled={disabled || shortFunds}
          reason={shortFunds ? "欧元不够" : undefined}
          onClick={install}
        >
          {target.modular
            ? "免手术快装"
            : `手术装回${servicePrice !== undefined ? ` · €$ ${servicePrice.toLocaleString("en-US")}` : ""}`}
        </Button>
      )}
    </>
  );
}
