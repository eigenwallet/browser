---
title: Use private windows and Tor Browser
description: Let Eigenwallet run in private windows, which Tor Browser always uses.
section: How-to guides
order: 3
nav: Private windows & Tor Browser
---

Firefox requires permission to run an extension in private windows.
Tor Browser uses private windows by default.
Until you give the permission, **Settings** > **Appearance** shows the tip **Allow in private windows**, and the **Settings** icon shows a dot.

## Allow private windows

1. Open `about:addons` and select **Eigenwallet**.
2. Set **Run in Private Windows** to **Allow**.
3. Reload the swap site.

<figure>
<a href="/screenshots/addons-private.webp"><img src="/screenshots/addons-private.webp" alt="about:addons details for Eigenwallet with Run in Private Windows set to Allow" width="1100" height="680"></a>
</figure>

## Sites in private windows

The extension handles a site in private windows as a separate entry.

- **Settings** > **Sites** shows a separate row for private windows, marked **Private windows**.
  The row for the same site in normal windows is then marked **Normal windows**.
- The **Swap** tab shows **Private window** after the host of a site in private windows.
- The **Allowed** switch of one row does not change the other row.
- A built-in site is allowed in private windows too.
  Its row for private windows shows after you open the site in a private window.
- **Add a website from an open tab** lists only the open tabs of the window kind that the wallet tab is in.
- **Default** applies only to the sites of the window kind that the wallet tab is in.

## Open a site from the Swap tab

The button of a **Private window** row uses a private window.
**Swap** and **Go to tab** bring the site's tab in the private window to the front.
**Open site** opens the site in a new tab of a private window.
If no private window is open, the extension opens one.

The arrow of a **Private windows** row in **Settings** > **Sites** also uses a private window.

## Wallet storage

Normal and private windows share the extension's wallet and swaps.
Closing a private window does not erase them.
