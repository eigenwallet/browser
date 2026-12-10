---
title: Installation
description: Add Eigenwallet to Firefox or remove it.
section: How-to guides
order: 1
nav: Installation
---

## Install

1. Open [browser.eigenwallet.org](https://browser.eigenwallet.org) and click **Add to Firefox**.
   Then click **Install (and check signature here)**.
2. Check the site name in Firefox's prompt and click **Continue to Installation**, then **Add**.
3. Select **Pin extension to toolbar** and click **OK**.

<figure>
<a href="/screenshots/install-add.webp"><img src="/screenshots/install-add.webp" alt="Firefox's Add Eigenwallet prompt with the Allow extension to run in private windows checkbox selected and the Add button" width="880" height="520"></a>
</figure>

Click the toolbar icon to open the wallet tab.

## Finish the setup

The wallet tab has two setup tips: **Pin to your toolbar** and **Allow in private windows**.
While a tip is open, the **Settings** icon at the right of the tab row shows a dot.

1. Click **Settings**.
   The tips are under **Finish setting up Eigenwallet**, at the top of **Appearance**.
2. Do the steps of each tip.
   A tip goes away when Firefox reports that it is done.

You need the private-window tip only for swap sites in private windows or Tor Browser.
See [private windows](/private-windows).

## Verify the extension

Firefox checks Mozilla's signature of the extension by itself.
In addition, binarybaron signs each released extension file with a PGP key.
You can check this signature before you install the file.
You need [GnuPG](https://gnupg.org/download/).

1. Open the **Downloads** page of [browser.eigenwallet.org](https://browser.eigenwallet.org).
   It shows the file name, for example `eigenwallet-mainnet-X.Y.Z.xpi`.
2. Download the file and its signature.
   The signature has the same link with `.asc` at the end.
   Replace `X.Y.Z` with the version from the file name.

   ```sh
   curl -O https://browser.eigenwallet.org/eigenwallet-mainnet-X.Y.Z.xpi
   curl -O https://browser.eigenwallet.org/eigenwallet-mainnet-X.Y.Z.xpi.asc
   ```

3. Import the signing key.

   ```sh
   curl -O https://raw.githubusercontent.com/eigenwallet/core/master/utils/gpg_keys/binarybaron.asc
   gpg --import binarybaron.asc
   ```

4. Verify the signature.

   ```sh
   gpg --verify eigenwallet-mainnet-X.Y.Z.xpi.asc eigenwallet-mainnet-X.Y.Z.xpi
   ```

   The output must say `Good signature from "binarybaron <binarybaron@unstoppableswap.net>"`.
   The primary key fingerprint must be exactly:

   ```
   35A8 44D7 F4B5 5BC4 4E18  0FF1 99B7 5D3E 1476 A26E
   ```

   The warning `This key is not certified with a trusted signature!` is expected if you have not certified the key yourself.
   This is the only warning that you can ignore.
   Do not install the file if the output says `BAD signature` or shows another fingerprint.
   Also do not install it if gpg shows a revocation or expiry warning for the key or a subkey, for example `This key has been revoked` or `Note: This key has expired!`.
   With a revoked or expired key, gpg can still show `Good signature` and the correct fingerprint.
5. Open `about:addons`, click the gear icon, and select **Install Add-on From File…**.
   Choose the verified `.xpi` file and click **Add**.

The **Install (and check signature here)** button checks the signature of this same file in the page.
Then it installs the file.
If you saved it with **Save Link As…** instead, verify that file in the same way.

## Remove

Finish any swaps and [back up your wallet](/wallet) first.
Removing the extension deletes its local wallets and swap data.

Open `about:addons`, click **…** next to Eigenwallet, then **Remove**.
