import { useEffect, useEffectEvent, useRef, type RefObject } from "react";

const PRESENCE_MS = 1_500;

export function useFirstLook(
  ref: RefObject<HTMLElement | null>,
  onLook: () => void,
) {
  const looked = useRef(false);
  const look = useEffectEvent(() => onLook());

  useEffect(() => {
    const element = ref.current;
    if (
      looked.current ||
      element === null ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    let inView = false;
    let lastInput = -Infinity;
    const tryLook = () => {
      if (
        !inView ||
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        performance.now() - lastInput > PRESENCE_MS
      ) {
        return;
      }
      stop();
      looked.current = true;
      look();
    };
    const onInput = () => {
      lastInput = performance.now();
      tryLook();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (
        event.pointerType !== "mouse" ||
        event.movementX !== 0 ||
        event.movementY !== 0
      ) {
        onInput();
      }
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        inView = entry.intersectionRatio >= 0.6;
        tryLook();
      },
      { threshold: [0, 0.6, 1] },
    );
    const stop = () => {
      observer.disconnect();
      removeEventListener("pointermove", onPointerMove);
      removeEventListener("pointerdown", onInput);
      removeEventListener("wheel", onInput);
    };

    observer.observe(element);
    addEventListener("pointermove", onPointerMove, { passive: true });
    addEventListener("pointerdown", onInput, { passive: true });
    addEventListener("wheel", onInput, { passive: true });
    return stop;
  }, [ref]);
}
