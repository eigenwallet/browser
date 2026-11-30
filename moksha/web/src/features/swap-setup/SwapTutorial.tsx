import useModalDialogOpen from "@/shared/lib/useModalDialogOpen";
import {
  Box,
  Button,
  Paper,
  Popper,
  Portal,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import type { Instance as PopperInstance } from "@popperjs/core";
import { useEffect, useId, useRef, useState } from "react";
import {
  swapTutorialFinished,
  swapTutorialPostponed,
  selectSwapTutorial,
} from "@/state/browserSettingsSlice";
import { usesExtension } from "@/engine-client/extensionTransport";
import { useBrowserSelector } from "@/state/store";
import {
  SWAP_TUTORIAL_DESKTOP_MEDIA_QUERY,
  SWAP_TUTORIAL_STEPS,
  WEBSITE_SWAP_TUTORIAL_STEPS,
  swapTutorialAnchorSelector,
  swapTutorialIsDue,
} from "@/state/swapTutorial";

type AnchorRect = { top: number; left: number; width: number; height: number };

function sameRect(a: AnchorRect | null, b: AnchorRect | null): boolean {
  if (a == null || b == null) return a === b;
  return (
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.height === b.height
  );
}

const RING_INSET = 6;

export default function SwapTutorial({ active }: { active: boolean }) {
  const dispatch = useAppDispatch();
  const record = useBrowserSelector(selectSwapTutorial);
  const rehydrated = useBrowserSelector(
    (state) => state.browserSettings._persist.rehydrated,
  );
  const desktop = useMediaQuery(SWAP_TUTORIAL_DESKTOP_MEDIA_QUERY);
  const [mountedAtMs] = useState(() => Date.now());
  const [stepIndex, setStepIndex] = useState(0);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<AnchorRect | null>(null);
  const popperRef = useRef<PopperInstance>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const textId = useId();

  const modalOpen = useModalDialogOpen();
  const open =
    active &&
    !modalOpen &&
    rehydrated &&
    swapTutorialIsDue(record, mountedAtMs);
  const steps = usesExtension
    ? WEBSITE_SWAP_TUTORIAL_STEPS
    : SWAP_TUTORIAL_STEPS;
  const step = steps[stepIndex];
  const last = stepIndex === steps.length - 1;

  useEffect(() => {
    if (!open) return;

    const selector = swapTutorialAnchorSelector(step.target);
    let element: HTMLElement | null = null;
    let elementObserver: ResizeObserver | null = null;

    const measure = () => {
      const found = document.querySelector<HTMLElement>(selector);
      if (found !== element) {
        element = found;
        elementObserver?.disconnect();
        elementObserver = null;
        setAnchor(found);
        if (found != null) {
          found.scrollIntoView({ block: desktop ? "nearest" : "center" });
          elementObserver = new ResizeObserver(measure);
          elementObserver.observe(found);
        }
      }
      const next =
        found == null
          ? null
          : (({ top, left, width, height }) => ({ top, left, width, height }))(
              found.getBoundingClientRect(),
            );
      setRect((current) => (sameRect(current, next) ? current : next));
    };

    measure();
    const page = document.querySelector('[data-testid="browser-app"]');
    const pageObserver = new MutationObserver(measure);
    if (page != null) {
      pageObserver.observe(page, { childList: true, subtree: true });
    }
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      pageObserver.disconnect();
      elementObserver?.disconnect();
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [open, step.target, desktop]);

  useEffect(() => {
    void popperRef.current?.update();
  }, [rect]);

  const visible = open && anchor != null && rect != null;
  useEffect(() => {
    if (!visible) return;
    const previous = document.activeElement as HTMLElement | null;
    cardRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dispatch(swapTutorialPostponed({ nowMs: Date.now() }));
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.({ preventScroll: true });
    };
  }, [visible, stepIndex, dispatch]);

  if (!visible) {
    return null;
  }

  const dockTop = rect.top + rect.height > window.innerHeight - 240;

  const card = (
    <Paper
      ref={cardRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={textId}
      tabIndex={-1}
      data-testid="swap-tutorial"
      data-step={step.target}
      elevation={8}
      sx={{
        width: desktop ? "min(20rem, calc(100vw - 24px))" : "100%",
        p: 2,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        outline: "none",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
        <Box aria-hidden sx={{ flex: 1, display: "flex", gap: 0.75 }}>
          {steps.map((tutorialStep, index) => (
            <Box
              key={tutorialStep.target}
              sx={{
                flex: 1,
                height: 4,
                borderRadius: 999,
                bgcolor: index <= stepIndex ? "primary.main" : "divider",
              }}
            />
          ))}
        </Box>
        <Typography variant="caption" color="text.secondary">
          {stepIndex + 1} of {steps.length}
        </Typography>
      </Box>
      <Typography id={titleId} variant="subtitle1" fontWeight={700}>
        {step.title}
      </Typography>
      <Typography id={textId} variant="body2" color="text.secondary">
        {step.text}
      </Typography>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          mt: 0.5,
          "& .MuiButton-root": { minHeight: 40, px: 2 },
        }}
      >
        <Button
          variant="text"
          data-testid="swap-tutorial-skip"
          onClick={() => dispatch(swapTutorialFinished())}
        >
          Skip
        </Button>
        <Button
          variant="contained"
          data-testid="swap-tutorial-next"
          sx={{ ml: "auto" }}
          onClick={() => {
            if (last) {
              dispatch(swapTutorialFinished());
            } else {
              setStepIndex(stepIndex + 1);
            }
          }}
        >
          {last ? "Done" : "Next"}
        </Button>
      </Box>
    </Paper>
  );

  return (
    <>
      <Portal>
        <Box
          aria-hidden
          data-testid="swap-tutorial-ring"
          sx={(theme) => ({
            position: "fixed",
            top: rect.top - RING_INSET,
            left: rect.left - RING_INSET,
            width: rect.width + 2 * RING_INSET,
            height: rect.height + 2 * RING_INSET,
            borderRadius: 3,
            border: "2px solid",
            borderColor: "primary.main",
            boxShadow: `0 0 0 100vmax ${
              theme.palette.mode === "dark"
                ? "rgba(0, 0, 0, 0.6)"
                : "rgba(0, 0, 0, 0.45)"
            }`,
            pointerEvents: "none",
            zIndex: theme.zIndex.modal - 1,
          })}
        />
      </Portal>
      {desktop ? (
        <Popper
          open
          anchorEl={anchor}
          popperRef={popperRef}
          placement="bottom-start"
          modifiers={[
            { name: "offset", options: { offset: [0, RING_INSET + 10] } },
            { name: "preventOverflow", options: { padding: 12 } },
          ]}
          sx={{ zIndex: "modal" }}
        >
          {card}
        </Popper>
      ) : (
        <Portal>
          <Box
            sx={{
              position: "fixed",
              left: 8,
              right: 8,
              ...(dockTop
                ? { top: "calc(8px + env(safe-area-inset-top))" }
                : { bottom: "calc(8px + env(safe-area-inset-bottom))" }),
              zIndex: "modal",
            }}
          >
            {card}
          </Box>
        </Portal>
      )}
    </>
  );
}
