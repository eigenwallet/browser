(() => {
  const network = "__MOKSHA_NETWORK__";
  const root = document.documentElement;
  root?.setAttribute("data-eigenwallet-extension", "__MOKSHA_VERSION__");
  root?.setAttribute("data-eigenwallet-extension-network", network);

  const OPEN = `[data-eigenwallet-open="${network}"]`;
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      if (event.target.closest(OPEN) === null) return;
      browser.runtime
        .sendMessage({ type: "moksha-open-extension-tab" })
        .catch((error: unknown) => {
          console.warn("Eigenwallet did not open its tab.", error);
        });
    },
    true,
  );
})();
