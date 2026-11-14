(() => {
  const buildCommit = "__MOKSHA_COMMIT__";
  const buildVersion = "__MOKSHA_VERSION__";
  let compatible = false;
  const network = "__MOKSHA_NETWORK__";
  const marker = `moksha-content-${network}`;
  const scope = globalThis as unknown as Record<string, unknown>;
  if (scope[marker]) return;
  scope[marker] = true;
  let port: ExtensionPort | null = null;
  let session: string | null = null;
  const clickCommands = ["start_swap", "resume_swap", "cancel_swap"];
  const reply = (message: Record<string, unknown>) =>
    window.postMessage(
      {
        channel: "moksha-extension",
        network,
        session,
        ...message,
        buildCommit,
        buildVersion,
      },
      location.origin,
    );

  let connectingSession: string | null = null;
  let connectRequested = false;
  let status = "connecting";
  const connect = async (probe = false): Promise<void> => {
    if (port !== null) {
      reply({ type: "status", state: status });
      return;
    }
    if (connectingSession === session) {
      if (!probe) connectRequested = true;
      reply({ type: "status", state: status });
      return;
    }
    const expectedSession = session;
    connectingSession = expectedSession;
    try {
      const result = (await browser.runtime.sendMessage({
        type: "moksha-site-connect",
        network,
        session: expectedSession,
        probe,
      })) as { state?: string } | undefined;
      if (session !== expectedSession) return;
      if (result?.state) status = result.state;
      reply({ type: "status", state: status });
    } catch (error) {
      if (session !== expectedSession) return;
      status = "error";
      reply({ type: "status", state: status, error: String(error) });
    } finally {
      if (connectingSession === expectedSession) {
        connectingSession = null;
        if (connectRequested) {
          connectRequested = false;
          void connect();
        }
      }
    }
  };
  browser.runtime.onMessage.addListener((message, sender) => {
    if (
      message?.type !== "moksha-site-access-result" ||
      message.session !== session ||
      sender.id !== browser.runtime.id ||
      sender.tab !== undefined ||
      sender.url?.startsWith(browser.runtime.getURL("")) !== true
    )
      return undefined;
    if (message.allowed === true && compatible) void connect();
    else {
      status = "permission_required";
      reply({ type: "status", state: status });
    }
    return Promise.resolve({ ok: true });
  });

  browser.runtime.onConnect.addListener((connection) => {
    if (
      connection.name !== "moksha-wallet" ||
      connection.sender?.id !== browser.runtime.id ||
      connection.sender.tab !== undefined ||
      connection.sender.url !== browser.runtime.getURL("background.html")
    )
      return;
    let attached = false;
    connection.onMessage.addListener((message) => {
      if (!attached) {
        if (
          message?.type !== "attach" ||
          message.origin !== location.origin ||
          message.network !== network ||
          message.session !== session ||
          port !== null
        ) {
          connection.disconnect();
          return;
        }
        if (!compatible || message.buildCommit !== buildCommit) {
          reply({
            type: "status",
            state: "update_required",
            error: "Update the extension, then reload this page.",
          });
          connection.disconnect();
          return;
        }
        attached = true;
        port = connection;
        status = "connecting";
        connection.postMessage({ type: "ready" });
        return;
      }
      if (port !== connection) return;
      if (message.type === "event") {
        const snapshot = JSON.parse(message.data!).extensionSnapshot;
        if (snapshot)
          status =
            snapshot.browserTaker.lifecycle.phase === "dead"
              ? "engine_stopped"
              : "connected";
      }
      reply(message);
    });
    connection.onDisconnect.addListener(() => {
      if (port !== connection) return;
      port = null;
      status = "wallet_closed";
      reply({
        type: "disconnected",
        error: "The wallet connection closed. Reconnect to continue.",
      });
    });
  });

  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data;
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      data?.channel !== "moksha-page" ||
      data.network !== network
    )
      return;
    if (data.type === "connect" || data.type === "probe") {
      if (typeof data.session !== "string" || data.session.length > 100) return;
      if (session !== data.session) {
        const previous = port;
        port = null;
        previous?.disconnect();
        session = data.session;
        connectRequested = false;
        status = "connecting";
      }
      compatible = data.buildCommit === buildCommit;
      reply({ type: "available" });
      if (!compatible) {
        const previous = port;
        port = null;
        previous?.disconnect();
        reply({ type: "status", state: "update_required" });
        return;
      }
      void connect(data.type === "probe");
      return;
    }
    if (
      data.session !== session ||
      !compatible ||
      data.buildCommit !== buildCommit
    )
      return;
    if (data.type === "open") {
      if (navigator.userActivation?.isActive !== true) {
        reply({ type: "open-failed" });
        return;
      }
      browser.runtime
        .sendMessage({ type: "moksha-open-wallet" })
        .catch((error: unknown) => {
          console.error("Could not open the wallet extension", error);
          reply({ type: "open-failed" });
        });
    } else if (data.type === "disconnect") {
      const connection = port;
      port = null;
      connection?.disconnect();
    } else if (data.type === "captcha-result" && port !== null) {
      port.postMessage({ type: "captcha-result", result: data.result });
    } else if (data.type === "command") {
      if (port === null) {
        reply({
          type: "rejected",
          id: data.id,
          error:
            "The wallet connection is not ready. Your request was not sent.",
        });
        return;
      }
      if (
        clickCommands.includes(data.command?.cmd) &&
        navigator.userActivation?.isActive !== true
      ) {
        reply({
          type: "rejected",
          id: data.id,
          error: "This needs a click on the page. Your request was not sent.",
        });
        return;
      }
      port.postMessage({ type: "command", id: data.id, command: data.command });
    }
  });
})();
