import type { KeyboardEvent } from "react";

export function revealOnTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Tab") {
    event.currentTarget.scrollIntoView({ block: "nearest" });
  }
}
