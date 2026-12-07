---
title: Set up your wallet
description: Create a new wallet, restore one, or open a wallet saved in this browser.
section: How-to guides
order: 2
nav: Set up your wallet
---

Set up your wallet in the extension, never on a swap site.
Swap sites cannot read your seed phrase.

## Start the setup

Open the extension. While no wallet is open, **Wallet setup** fills the whole **Wallet** tab under the tab row.
The steps of the setup are at the top of the card, and its buttons are at the bottom.
**Swap**, **History** and **Transactions** are unavailable until a wallet is open.

On a first visit, the setup asks **How do you want to start?**.
If this browser already has a saved wallet, the setup opens on **Open a saved wallet**.
Click **Back** to see all options.

**Settings** stays available during the setup, for example to check the [Bitcoin and Monero nodes](/settings#bitcoin-and-monero-nodes) or the [sync servers](/settings#sync-servers) before you restore.
When you come back, the setup is still on its step and keeps what you entered.

## Choose an option

Select an option, then click **Continue**.

<figure>
<a href="/screenshots/wallet-setup-options.webp"><img src="/screenshots/wallet-setup-options.webp" alt="Wallet setup, How do you want to start? with four options: Create a new wallet, Restore from seed phrase, Open a saved wallet, Restore from backup file" width="1040" height="800"></a>
</figure>

## Create a new wallet

1. Select **Create a new wallet** and click **Continue**.
   The **Save your seed phrase** step shows 12 words.
   If **Reveal the seed phrase** covers them, click it.
2. Write down the 12 words in order and store them safely.
   **Copy words** copies them to the clipboard.
3. Select **I have written down my seed phrase**, then click **Create wallet**.

<figure>
<a href="/screenshots/wallet-seed.webp"><img src="/screenshots/wallet-seed.webp" alt="The Save your seed phrase step, with the twelve words hidden behind Reveal the seed phrase" width="1040" height="800"></a>
</figure>

If you open **Settings** during this step, the words leave the page.
When you come back, click **Reveal the seed phrase** again if it covers the words.
Then select **I have written down my seed phrase** again.

Anyone with these words can take your Bitcoin.
See [Save the seed phrase](/wallet#save-the-seed-phrase) for how to find them again later.

## Restore from seed phrase

1. Select **Restore from seed phrase** and click **Continue**.
2. Enter the 12 words in order, separated by spaces.
   The counter shows how many words you entered, for example **0/12 words**.
3. Click **Restore wallet**.
   If the phrase is not valid, the step shows the error.

<figure>
<a href="/screenshots/wallet-restore-seed.webp"><img src="/screenshots/wallet-restore-seed.webp" alt="The Enter your seed phrase step with an empty Seed phrase field, 0/12 words, and the Restore wallet button" width="1040" height="800"></a>
</figure>

The extension restores the wallet's balance and the swaps started with it.
Swap data comes back from the configured [sync servers](/settings#sync-servers), and from the [on-chain backups](/settings#swap) of swaps that had them.
The first time the restored wallet opens, it does a [full scan](/settings#bitcoin-wallet) of the chain.

## Open a saved wallet

Use this to switch between wallets saved in this browser.
The option is unavailable until this browser has a saved wallet.

1. If a wallet is open, go to **Settings** > **Wallet** and click [**Close wallet**](/settings#close-wallet).
   The setup starts again on **Open a saved wallet**.
2. Select a wallet. Each wallet has a two-word name and an icon, which stay the same on every device.
   Under the name are the date the wallet was created and the start of its ID.
3. Click **Open wallet**.

<figure>
<a href="/screenshots/wallet-open-saved.webp"><img src="/screenshots/wallet-open-saved.webp" alt="The Open a saved wallet step listing two wallets with their names and icons, and the Open wallet button" width="1040" height="800"></a>
</figure>

## Restore from backup file

A backup file restores the full profile, including swap data.
The option is unavailable while a wallet is open.

1. If a wallet is open, go to **Settings** > **Wallet** and click [**Close wallet**](/settings#close-wallet).
2. Click **Back** to see all options, select **Restore from backup file**, and click **Continue**.
3. Click **Choose ZIP file** and select your backup file. Its name starts with `eigenwallet`.
4. Click **Restore wallet**.

<figure>
<a href="/screenshots/wallet-restore-backup.webp"><img src="/screenshots/wallet-restore-backup.webp" alt="The Restore from a backup file step with the Choose ZIP file area and the Restore wallet button" width="1040" height="800"></a>
</figure>

To make a backup file, see [Download a backup](/wallet#download-a-backup).
