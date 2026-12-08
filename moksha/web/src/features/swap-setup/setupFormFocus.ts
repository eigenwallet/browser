export type SetupFormTarget = "amount" | "start";

const ANCHOR_ATTRIBUTE = "data-setup-target";

export function setupFormAnchor(
  target: SetupFormTarget,
): Record<typeof ANCHOR_ATTRIBUTE, SetupFormTarget> {
  return { [ANCHOR_ATTRIBUTE]: target };
}

export function focusSetupFormTarget(target: SetupFormTarget) {
  window.requestAnimationFrame(() => {
    const anchor = document.querySelector<HTMLElement>(
      `[${ANCHOR_ATTRIBUTE}="${target}"]`,
    );
    const control =
      anchor?.matches("input, button") === true
        ? anchor
        : anchor?.querySelector<HTMLElement>("input, button");
    control?.focus();
  });
}
