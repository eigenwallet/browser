---
title: Fix common problems
description: What to do when the site can't find the extension, a button doesn't work, the wallet is not synced, or a swap stops.
section: How-to guides
order: 5
nav: Fix common problems
---

## The site cannot find the extension

If a swap site shows **Install Eigenwallet extension** although the extension is installed:

1. Check that Eigenwallet is enabled in `about:addons`, then reload the site.
2. For private windows and Tor Browser, [allow private-window access](/private-windows).
3. Check that the site is allowed in the extension's **Settings** > **Sites**. See [site access](/sites-and-extension#manage-access).

## The site says Wallet required

The swap form shows **Wallet required** while no wallet is open in the extension.
Click **Open Eigenwallet**, then [set up your wallet](/wallet-setup).

## Start swap does nothing

The popup window accepts **Start swap** only after it has been in focus for a second.
Click inside the popup window, wait a second, then click **Start swap** again.

## The offer ran out of time

You have 90 seconds to answer an offer in the popup window.
On the site, click **Try again** to get a new offer.

The wallet tab shows the same dialog, **The offer ran out of time**.
There, **Details** shows the error of the wallet engine, and **Done** closes the dialog.

## The buttons of the swap sites are off

On the **Swap** tab, the buttons of the **Swap sites** table are off while a swap sets up.
To go on with that swap, click **Finish in popup** in the row of its site, and answer the steps in the popup window.
To stop it, click **Cancel** in the swap form on the site.
The buttons work again when the setup ends.

The buttons are also off while the wallet engine is stopped. See [The engine stopped](#the-engine-stopped).

## Balance is not up to date

1. On the **Wallet** tab, click the refresh button at the right of the balance.
2. If a transaction is still missing, click **Full scan** in **Settings** > **Wallet**.
3. Check the **Bitcoin** item in the status bar. See [A server does not answer](#a-server-does-not-answer).

## Not synced

When a wallet sync fails, the header shows **Not synced**.
Click it to open **Wallet sync failed**.
Your balance may be out of date.
The wallet tries again by itself: first after 15 seconds, then with longer waits up to 3 minutes.
It does not try while a swap runs.

- To try now, click **Retry now**.
- To see the error, open **Technical details**.

**Not synced** goes away when a sync succeeds.
If the sync keeps failing, check the Bitcoin servers.

## A server does not answer

The status bar shows how many servers answer, for example **Monero 7/8**.
The dot is green when all servers answer, amber when some answer, and red when none answers.

1. Click **Bitcoin** or **Monero** in the status bar.
   The Settings tab of that list opens.
2. Find the rows that say **Not reachable**. Hold the pointer over the words to see the error.
3. Click **Test all** to ask every node again.
4. Remove a node that keeps failing with its trash icon, or add another node.
5. If you changed the Bitcoin nodes, open **Settings** > **Engine** and click **Restart wallet engine**.
   A change of the Monero nodes applies at once.

See [Bitcoin and Monero nodes](/settings#bitcoin-and-monero-nodes).

For the sync servers, the status bar shows **Sync** with **Needs attention** or **Failed**.
Click it to open **Settings** > **Sync servers**.
The **Sync** section of [Diagnostics](/settings#diagnostics) shows the state of each server.

## A swap is paused

A swap is paused when it was suspended, or when the engine could not resume it.
The status bar then shows, right of the balance, for example **One swap stopped**.
In a narrow window, it shows only the number of open swaps.

To resume the swap, do one of these:

- Click **One swap stopped** in the status bar. The **Open swaps** dialog opens. Click **Resume** beside the swap.
- On the **Swap** tab, click **Resume** on the swap.

**History** shows a paused swap as **Paused**.
Keep Firefox running until the swap finishes.
Missing a refund deadline can cost you the Bitcoin in the swap.

## The engine stopped

When the wallet engine stops, the dialog **The engine stopped** opens.
It shows the reason and these choices:

- **Reload** restarts the wallet engine. It reopens the wallet and resumes its swaps. Use this first.
- **Start without opening the wallet** restarts the engine in [recovery mode](#recovery-mode). Use this if the engine stops again while it opens the wallet.
- **Ignore** closes the dialog, so you can read the page.
  The Escape key does the same. A click outside the dialog does not close it.

After you close the dialog, a notice at the top of the **Swap** tab keeps the reason and a **Reload** button.
The **Engine** dot in the status bar is red.
**Settings** > **Engine** shows **Stopped** and the reason.

Swaps do not run while the engine is stopped.

If the engine stops before the window loads, the window shows **The engine stopped**, the reason, **Reload** and the list of engine crashes.

## Recovery mode

In recovery mode, the engine runs without opening a wallet.
The **Swap** tab shows **Recovery mode**.
No swaps run, and **History**, **Transactions** and **Wallet** are unavailable.

1. Check **Settings** and [Diagnostics](/settings#diagnostics), for example the node lists and the log.
2. Click **Reopen selected wallet** on the **Swap** tab.
   The engine restarts, opens the wallet and resumes its swaps.

## Find the log and the crash list

1. Open **Settings** > **Engine** and click **Diagnostics**.
2. Click **Log** for the log, or **Crashes** for the engine crashes.

The log stays readable while the engine is stopped.
See [Read the log](/settings#read-the-log).

## Report a problem

Include your browser, the swap ID, and the relevant log lines or crash report from [Diagnostics](/settings#diagnostics).
The swap ID is in the **Swap details** of the swap on the **History** tab.
Review the log before you share it.
