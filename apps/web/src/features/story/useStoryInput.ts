import type { TurnInput } from "@cp/core";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { layerOpen } from "../../ui/layers";
import { useNarrativePrefs } from "../settings/prefs";
import { buildOpeningPrompts } from "./OpeningGuide";
import { peekOnTop } from "./peek";
import type { StoryPanels } from "./useStoryPanels";
import type { StorySession } from "./useStorySession";

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, select") !== null)
  );
}

export function ignoreStoryKey(e: KeyboardEvent) {
  return (
    e.defaultPrevented ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.repeat ||
    isTyping(e.target)
  );
}

export function useStoryInput(
  { story, saveId, version, refreshTurn, view, busy }: StorySession,
  panels: StoryPanels,
) {
  const { setDraft, submit: submitStory } = story;
  const { choiceFillOnly } = useNarrativePrefs();
  const send = useCallback(
    (input: TurnInput) => {
      if (!view || view.checkpointError || view.checkpoint?.baseVersion === version) return;
      void submitStory(saveId, version, { kind: "input", input }, refreshTurn);
    },
    [submitStory, saveId, version, view, refreshTurn],
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const focusInputEnd = useCallback(() => {
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el || el.disabled) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  }, []);

  const inputLocked =
    !view ||
    busy ||
    !!view.death ||
    !!view.ended ||
    !!view.checkpointError ||
    view.checkpoint?.baseVersion === version;
  function prompt(text: string, boost?: boolean) {
    if (inputLocked) return;
    if (choiceFillOnly) {
      setDraft({ text, travel: undefined, ...(boost === undefined ? {} : { sandevistan: boost }) });
      focusInputEnd();
    } else send({ text, ...(boost ? { sandevistan: true } : {}) });
  }
  function choose(index: number) {
    const choice = view?.offers.choices[index];
    if (choice)
      prompt(choice.text, !!view?.sandevistan && !!choice.source?.includes(view.sandevistan.name));
  }
  // 单一键盘监听；输入法候选态、子面板先消费的按键以及焦点导航不进入游戏操作。
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!view || ignoreStoryKey(event) || (layerOpen() && !peekOnTop())) return;
    const { expand, pinBlock, openMap, showGear, toggleScan, scan, setFocusMode, setAtEsc } =
      panels;
    const key = event.key.toLowerCase();
    switch (key) {
      case "tab":
        if (expand || event.shiftKey || event.target !== document.body) return;
        toggleScan();
        break;
      case "/":
        if (expand || !inputRef.current || inputRef.current.disabled) return;
        focusInputEnd();
        break;
      case "o":
        showGear();
        break;
      case "p":
        pinBlock("bio");
        break;
      case "j":
        pinBlock("track");
        break;
      case "t":
        pinBlock("unread");
        break;
      case "m":
        openMap();
        break;
      case "h":
        setFocusMode((v) => !v);
        break;
      case "escape":
        if (scan) toggleScan();
        else setAtEsc(true);
        break;
      default: {
        if (expand || !/^[1-5]$/.test(key) || inputLocked) return;
        const index = Number(key) - 1;
        if (view.offers.choices[index]) choose(index);
        else if (view.turns.length === 0 && view.offers.choices.length === 0) {
          const opening = buildOpeningPrompts(view)[index];
          if (!opening) return;
          prompt(opening.text);
        } else return;
      }
    }
    event.preventDefault();
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
  return { inputRef, focusInputEnd, send, choose, onSendPrompt: inputLocked ? undefined : prompt };
}
export type StoryInput = ReturnType<typeof useStoryInput>;
