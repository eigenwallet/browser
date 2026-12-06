(() => {
  const element = (id: string) => {
    const found = document.getElementById(id);
    if (found === null) throw new Error(`The popup has no #${id}`);
    return found;
  };
  element("close").addEventListener("click", () => window.close());

  const record = (value: unknown, name: string) => {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error(`The verification info has no ${name}`);
    return value as Record<string, unknown>;
  };
  const text = (value: unknown, name: string) => {
    if (typeof value !== "string")
      throw new Error(`The verification info has no ${name}`);
    return value;
  };

  const read = (result: unknown) => {
    const info = record(result, "widget");
    const maker = record(info.maker, "maker");
    const { routes, quoteUrl } = maker;
    if (
      !Array.isArray(routes) ||
      routes.length === 0 ||
      !routes.every((route) => typeof route === "string")
    )
      throw new Error("The verification info has no maker routes");
    if (info.wallet !== null && typeof info.wallet !== "string")
      throw new Error("The verification info has no wallet");
    if (quoteUrl !== undefined && typeof quoteUrl !== "string")
      throw new Error("The verification info has an invalid quote URL");
    return {
      origin: text(info.origin, "website"),
      network: text(info.network, "network"),
      wallet: info.wallet,
      maker: {
        label: text(maker.label, "maker name"),
        address: text(maker.address, "maker address"),
        peerId: text(maker.peerId, "maker peer ID"),
        routes: routes as string[],
        quoteUrl,
      },
    };
  };

  const show = (result: unknown) => {
    const { origin, network, wallet, maker } = read(result);
    element("origin").textContent = origin;
    element("network").textContent = network;
    element("maker-label").textContent = maker.label;
    element("maker-address").textContent = maker.address;
    element("maker-peer").textContent = maker.peerId;
    const others = maker.routes.slice(1);
    element("maker-routes").replaceChildren(
      ...others.map((route) => {
        const item = document.createElement("li");
        item.textContent = route;
        return item;
      }),
    );
    element("maker-routes-field").hidden = others.length === 0;
    if (maker.quoteUrl !== undefined)
      element("maker-quote").textContent = maker.quoteUrl;
    element("maker-quote-field").hidden = maker.quoteUrl === undefined;
    element("wallet").textContent = wallet ?? "No wallet open";
  };

  browser.runtime
    .sendMessage({ type: "moksha-verify-info" })
    .then(show)
    .catch((error: unknown) => {
      element("info").hidden = true;
      const message = element("error");
      message.textContent = `Could not load what to verify: ${
        error instanceof Error ? error.message : String(error)
      }`;
      message.hidden = false;
    });
})();
