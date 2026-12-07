---
title: Use and back up your wallet
description: See your balance, receive Bitcoin, read your transactions and swaps, and back up your wallet.
section: How-to guides
order: 4
nav: Wallet and backups
---

The extension window has the tabs **Swap**, **History**, **Transactions** and **Wallet**.
**History**, **Transactions** and **Wallet** need an open wallet.
They are unavailable in [recovery mode](/troubleshooting#recovery-mode).
During the [wallet setup](/wallet-setup), the **Wallet** tab shows the setup, and **Swap**, **History** and **Transactions** are unavailable.

## See your balance

Click **Wallet**, or click the balance at the left end of the status bar.

**Bitcoin balance** shows all Bitcoin in the wallet, including Bitcoin that is not confirmed yet.
If a part is unconfirmed, the line under the balance says how much, for example **0.0005 BTC of it is unconfirmed**.
While the wallet syncs, the balance is grey and a spinner shows after it.

The wallet syncs when it opens.
To check for new transactions, click the refresh button at the right of the balance.
It asks the Bitcoin servers about the addresses that the wallet already uses.
This is the same as **Fast sync** in [Settings > Wallet](/settings#wallet).

If a sync fails, the header shows **Not synced**.
See [Balance is not up to date](/troubleshooting#balance-is-not-up-to-date).

<figure>
<a href="/screenshots/wallet-page.webp"><img src="/screenshots/wallet-page.webp" alt="The Wallet tab with the Bitcoin balance and its refresh button, the Bitcoin address with Copy address and Show QR code, and View seed phrase" width="1040" height="800"></a>
</figure>

## Receive Bitcoin

The **Your Bitcoin address** card shows the address that receives Bitcoin.

- To copy the address, click **Copy address**, or click the address.
  The icon of the button changes to a check mark.
- To show a QR code, click **Show QR code**.
  The **Scan QR code** dialog shows the code, the address and **Copy address**.

The card shows the next unused address of the wallet.
After a payment to that address arrives and the wallet syncs, the card shows a new address.

## View your transactions

Click **Transactions**.
The table lists the Bitcoin transactions of the wallet, newest first.
It also lists the Monero that each swap sent to your Monero address, as **Monero redeemed**.
If the wallet has no transactions, the tab says **No transactions yet**.

Each row shows:

- **Date**: the day and time. **Today** and **Yesterday** replace the date when they apply.
- **Transaction**: what the transaction did, for example **Received**, **Sent**, **Bitcoin locked for a swap**, **Swap refunded** or **Monero redeemed**.
  A **Swap** label marks a transaction of a swap.
  A **Pending** label marks a transaction that is not confirmed yet.
  The line under it shows the address, or for a swap lock the Monero amount of the swap.
- **Amount**: the change of your balance. Green amounts came in.

To see more about a transaction, click the info button (**View details**) or click the row.
A transaction of a swap opens the **Swap details** of its swap.
Any other transaction opens **Transaction details**: the type, the amount, the network fee of a send, the status, the date, the address and the transaction ID.
The address and the transaction ID each have a copy button.

To open a transaction in a block explorer, click the arrow button at the end of the row.
The **Transaction details** dialog also has **Open in block explorer**.

<figure>
<a href="/screenshots/transactions.webp"><img src="/screenshots/transactions.webp" alt="The Transactions tab with received, sent and swap transactions, each with an info button and a block explorer button" width="1040" height="800"></a>
</figure>

## View your swaps

Click **History**.
The table lists the swaps of this wallet.
Unfinished swaps come first, then finished swaps, newest first.
If the wallet has no swaps, the tab says **No swaps yet. A swap that you start on a swap site shows here.**

Each row shows:

- **Date**: when the swap finished. An unfinished swap shows when it last changed, for example **Updated 03.12.2026, 10:00**.
- **Result**: **Swap complete**, **Bitcoin refunded**, or another end state of the swap.
  An unfinished swap shows **In progress** while it runs, and **Paused** while it waits for you to resume it.
- **Bitcoin** and **Monero**: the amounts that the swap agreed, before network fees.
  The bold amount is the one that the result is about: the Monero of a complete swap, the Bitcoin of any other swap.
  A refunded swap shows no Monero.

Click **View details**, or click the row, to open **Swap details**.
It shows the result, the Monero receive address, the steps of the swap, the IDs of its transactions and the swap ID.
To copy an ID, click the copy button after it.
The dialog updates while the swap runs.

An unfinished swap that has no details yet has **Open on Swap tab** in place of **View details**.
To resume a paused swap, see [A swap is paused](/troubleshooting#a-swap-is-paused).

If the wallet gets swap data from a sync server, the tab says **Getting swap data from the sync server**.
If a swap cannot be read, its row says **Could not read this swap** and has the error under **Technical details**.

<figure>
<a href="/screenshots/history.webp"><img src="/screenshots/history.webp" alt="The History tab with a paused swap at the top, then complete, refunded and other finished swaps with View details, and One swap stopped in the status bar" width="1040" height="800"></a>
</figure>

## Save the seed phrase

The seed phrase is 12 words that restore this wallet.

1. On the **Wallet** tab, click **View seed phrase**.
   The **Seed phrase** page opens.
2. Make sure that nobody can see your screen, then click **Reveal the seed phrase**.
   The page shows the 12 words, numbered in order.
3. Write the words down in this order and keep them offline.
4. Click **Hide words** to hide the words again, or click **Done** to go back to the **Wallet** tab.

**Copy words** copies the 12 words to the clipboard.
To keep the words offline, write them down instead.
When you leave the page, the words are hidden again.

> [!WARNING]
> Anyone who has these words can take your coins.
> Never type them into a website, and never share them with anyone, including support.

<figure>
<a href="/screenshots/recovery-phrase.webp"><img src="/screenshots/recovery-phrase.webp" alt="The Seed phrase page before the reveal, with Reveal the seed phrase, the warning and Done" width="1040" height="800"></a>
</figure>

## Download a backup

A backup file is a ZIP file.
It holds the seed phrase of this wallet in plain text and the swap data of this wallet.
It is not encrypted.
Keep it as safe as the seed phrase.

To download a backup file:

1. Click the gear icon to open **Settings**, then click the **Wallet** tab.
2. In the **Download backup file** row, click **Download**.

The file name starts with `eigenwallet` and contains the date and time of the download.

After a swap locks its Bitcoin, the wallet tab shows **Swap started!** with **Download backup**.
This button downloads the same file.

The file holds the swap data at the time of the download.
Download a new backup after you start a swap.

<figure>
<a href="/screenshots/settings-wallet.webp"><img src="/screenshots/settings-wallet.webp" alt="Settings, Wallet tab, with Fast sync and Full scan, Download backup file marked Secret, and Close wallet" width="1040" height="800"></a>
</figure>

## Seed phrase or backup file

Both restore the wallet and its Bitcoin balance.
They differ in where the swap data comes from:

- **Seed phrase**: the swaps come back from the configured [sync servers](/settings#sync-servers).
  With [**On-chain backup**](/settings#swap) on, the swaps that started with it on can also be restored from the seed phrase alone.
- **Backup file**: the file has the swap data, up to the time of the download.

To restore, see [Restore from seed phrase](/wallet-setup#restore-from-seed-phrase) or [Restore from backup file](/wallet-setup#restore-from-backup-file).

## Sync storage

Sync servers store encrypted copies of the swap data of your wallet.
They can see your wallet's Peer ID, the sizes and times of uploads, and your IP address.
To choose the servers, see [Sync servers](/settings#sync-servers).
