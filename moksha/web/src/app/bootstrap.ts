void (
  import.meta.env.VITE_FIREFOX_EXTENSION === true
    ? import("@/extension/wallet-ui/bootstrap")
    : import("@/website/bootstrap")
)
  .then(({ start }) => start())
  .catch((error: unknown) => {
    const card = document.querySelector(".bootstrap-card")!;
    card.classList.add("bootstrap-failed");
    card.querySelector("h1")!.textContent = "The wallet page failed to start";
    for (const node of card.querySelectorAll(".bootstrap-loading"))
      node.remove();
    const detail = document.createElement("p");
    detail.textContent = error instanceof Error ? error.message : String(error);
    const retry = document.createElement("button");
    retry.textContent = "Reload page";
    retry.addEventListener("click", () => location.reload());
    card.append(detail, retry);
  });
