import { useEffect, useState, type MouseEvent } from "react";
import {
  HOME,
  PAGES,
  routeFromHash,
  routeHash,
  shownRoute,
  type Route,
} from "./routes";

export function useHashRoute({
  walletReady,
  reopeningWallet,
  walletScreensEnabled,
  setupOpen,
}: {
  walletReady: boolean;
  reopeningWallet: boolean;
  walletScreensEnabled: boolean;
  setupOpen: boolean;
}) {
  const [route, setRoute] = useState<Route>(() =>
    routeFromHash(window.location.hash),
  );
  const shown = shownRoute(route, walletScreensEnabled, setupOpen);
  const shownHash = routeHash(shown);
  const [lastShown, setLastShown] = useState(shown);
  const [diagnosticsBack, setDiagnosticsBack] = useState<Route>(HOME);
  if (routeHash(lastShown) !== shownHash) {
    setLastShown(shown);
    if (shown.page === "diagnostics" && lastShown.page !== "diagnostics")
      setDiagnosticsBack(lastShown.page === "settings" ? lastShown : HOME);
  }
  const walletIsReadyOrReopening = walletReady || reopeningWallet;
  const [walletWasReady, setWalletWasReady] = useState(
    walletIsReadyOrReopening,
  );
  if (walletIsReadyOrReopening !== walletWasReady) {
    setWalletWasReady(walletIsReadyOrReopening);
    if (walletReady) setRoute(HOME);
  }

  useEffect(() => {
    const handleHashChange = () => {
      setRoute(routeFromHash(window.location.hash));
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    const [address] = window.location.href.split("#");
    if (window.location.href === `${address}${shownHash}`) return;

    window.history.replaceState(null, "", `${address}${shownHash}`);
  }, [route, shownHash]);

  const open = (next: Route) => {
    setRoute(next);
    const hash = routeHash(next);
    if (window.location.hash !== hash) window.location.hash = hash;
  };
  const navigate = (event: MouseEvent, next: Route) => {
    event.preventDefault();
    open(next);
  };
  const back =
    shown.page === "diagnostics" ? diagnosticsBack : PAGES[shown.page].back;

  return { shown, shownHash, back, open, navigate };
}
