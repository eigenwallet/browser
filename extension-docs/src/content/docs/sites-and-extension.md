---
title: Site access
description: Connect a swap site and control its access to your wallet.
section: Concepts
order: 1
nav: Site access
---

A swap site is a website that shows the extension's swap form.
The site chooses the maker, and you enter the amount in the form.
The extension holds your wallet and runs the swap.
You enter your addresses and accept the offer in the extension's popup window.
Extension pages have an address that starts with `moz-extension://`.

## The Swap tab

The **Swap** tab of the wallet tab shows your swaps at the top, under **Your swaps**.
A wallet that has no swap on the tab and none in **History** shows **Your first swap** there; see [Make your first swap](/first-swap#open-the-swap-site).
If you swapped before and no swap is on the tab, the tab starts with the sites.

Under the swaps, the **Swap sites** table lists the allowed swap sites.
Each row shows the site, its status and a button.
The **Site** column shows the host of the site on one line.
A host that is too long fades out at the end. Hold the pointer over it to see the full address.
The default site comes first.

The status is a dot and a word:

| Status | Meaning | Button |
| --- | --- | --- |
| **Connected** | A tab of the site shows the swap form. | **Swap** brings that tab to the front. |
| **Not open** | No tab of the site is open. | **Open site** opens the site in a new tab. |
| **Reload needed** | A tab of the site is open, but it has no swap form. Reload that tab. | **Go to tab** brings that tab to the front. |
| **Setting up a swap** | A swap of this site waits for you in the popup. Three moving dots follow the words. | **Finish in popup** brings the popup to the front. |

To see the maker that a connected site names, hold the pointer over **Connected**.

**Add a site**, in the head of the table, opens **Settings** > **Sites**.

<figure>
<a href="/screenshots/swap-sites.webp"><img src="/screenshots/swap-sites.webp" alt="The Swap tab with the Swap sites table: a connected site with a Swap button, two sites that are not open, and a site that needs a reload with Go to tab" width="1040" height="800"></a>
</figure>

### While a swap sets up

The swap setup runs in the popup window, and you answer its steps only there.
The wallet tab does not show the steps.

- The row of the site of the swap shows **Setting up a swap** and **Finish in popup** until the setup ends.
  If that site has no row in the table, or the wallet does not know the site of the setup, an extra row shows at the top, and without a known site it is named **Swap setup**.
- The buttons of the other sites are off until the setup ends.
  Hold the pointer over a button to see why.
- A CAPTCHA of the maker can also show in the wallet tab.
- If the setup fails, the wallet tab shows a dialog with the reason.

The buttons are also off while the wallet engine is stopped.

## Connect a site

The built-in sites show the swap form with no setup.
To add another site:

1. Open the site in a tab.
2. In the wallet tab, click **Add a site** on the **Swap** tab, or open **Settings** > **Sites**.
3. Click **Add a website from an open tab**.
   The list shows the address of each open site and the title of its tab.
4. Select the site and check its address.
5. Click **Enable** and the address of the site.
6. If Firefox asks for access to the site, allow it.

The open tabs of the site then show the swap form.
If a tab shows no form, the site's status is **Reload needed**: reload that tab.

You can add only an HTTPS site.
An added site stays enabled until you close Firefox.
After a restart of Firefox, add it again.

## Manage access

Open **Settings** > **Sites**.
The **Swap sites** table has one row for each site.
Each row says whether the site is built in or added.
A site has the same access in normal and private windows; see [private windows](/private-windows).

- The **Allowed** switch allows or blocks the site.
  When you turn it off, the swap form on the site's open tabs closes immediately.
  For a built-in site, the extension keeps your choice after a restart of Firefox.
  For an added site, turning the switch on again asks Firefox for access again.
- **Default** selects the site that the **Swap** tab lists first.
  You can select only an allowed site.
- The arrow at the end of a row opens the site, or brings its open tab to the front.
  The arrow works only for an allowed site, and it does not change the access.

<figure>
<a href="/screenshots/sites-settings.webp"><img src="/screenshots/sites-settings.webp" alt="Settings, Sites tab: the Swap sites table with the Allowed switches, the Default selection and the Add a website from an open tab button" width="1040" height="800"></a>
</figure>

## What a site can and cannot do

A site shows the swap form in an `<eigenwallet-swap>` tag of its page.
The form is a page of the extension.
The site's own scripts cannot read the form, and the extension sends them no messages.

- The site chooses the maker in that tag.
  The form swaps only with this maker.
- The form gets only what it needs to set up a swap: whether a wallet is open, how much Bitcoin it can spend, and the quotes of its maker.
  It does not get your addresses or your seed phrase.
- The form sends only the amount.
  It cannot set your addresses, accept an offer, or suspend or resume a swap.
  You do these in the extension.
- A site cannot add itself or make the extension ask for access.
  Only you add a site, in the wallet tab.
- Each built-in site and each site that you added can see that the extension is installed, its network and its version.
  It can see this on every port of its host, in normal windows, and in private windows if you allow the extension there; see [private windows](/private-windows).
  A built-in site can see this also when you turn it off.
  An added site can see this while you allow it.
  After you turn a site off, its open tabs can still see this until they reload.
- The website that offers the extension, browser.eigenwallet.org and eigenwallet.org, can see the same three things.
  It is not a swap site: it has no swap form, and it has no switch in the wallet tab.
  Its **Continue in Eigenwallet** buttons open the wallet tab when you click them.
  The site's own scripts cannot open it.

The site can cover or move the form.
For this reason, the form confirms nothing.
Check the addresses and the offer in the popup window before you click **Start swap**.

## Verify the swap form

To make sure that a form comes from the extension, click **Maker** above the form.
The extension's toolbar icon then shows a green check mark.
A window opens with the site, the network, the maker that the site chose, and your wallet.
