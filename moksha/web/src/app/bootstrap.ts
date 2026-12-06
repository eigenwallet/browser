if (window.top !== window)
  throw new Error("The wallet page does not run in a frame");

void import("@/extension/wallet-ui/bootstrap")
  .then(({ start }) => start())
  .catch((error: unknown) => {
    const card = document.querySelector(".bootstrap-card")!;
    card.classList.add("bootstrap-failed");
    card.querySelector("h1")!.textContent = "The wallet page failed to start";
    const detail = document.createElement("p");
    detail.textContent = error instanceof Error ? error.message : String(error);
    const retry = document.createElement("button");
    retry.textContent = "Reload page";
    retry.addEventListener("click", () => location.reload());
    card.append(detail, retry);
  });
