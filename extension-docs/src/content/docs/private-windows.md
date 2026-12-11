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

A site has the same access in normal and private windows.

- **Settings** > **Sites** and the **Swap** tab show one row for each site.
- The **Allowed** switch allows or blocks the site in both kinds of window.
- A built-in site is allowed in private windows too.
- **Add a website from an open tab** lists only the open tabs of the window kind that the wallet tab is in.
  The site that you add is then allowed in both kinds of window.

## Open a site from the Swap tab

**Swap** and **Go to tab** bring an open tab of the site to the front.
If the site is open in a normal and in a private window, they use the tab in the window kind that the wallet tab is in.
**Open site** opens the site in a new tab of the window that the wallet tab is in.

The arrow of a row in **Settings** > **Sites** does the same.

## Wallet storage

Normal and private windows share the extension's wallet and swaps.
Closing a private window does not erase them.
