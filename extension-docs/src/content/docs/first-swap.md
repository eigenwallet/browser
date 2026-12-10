---
title: Make your first swap
description: Fund your wallet, accept an offer, and receive Monero.
section: Get started
order: 1
nav: Make your first swap
---

[Install the extension](/install) before you start.
You need Bitcoin in another wallet and a Monero receiving address.
Confirmation times vary; allow about an hour.

## Create a wallet

Click the toolbar icon to open the wallet tab.
Select **Create a new wallet** and click **Continue**.
If **Reveal the seed phrase** covers the 12 words, click it.
Write down the words in order.
Select **I have written down my seed phrase**, then click **Create wallet**.
See [backups](/wallet) for how to store and use these words.
To restore or open a wallet instead, see [Set up your wallet](/wallet-setup).

<figure>
<a href="/screenshots/wallet-seed.webp"><img src="/screenshots/wallet-seed.webp" alt="The Save your seed phrase step, with the twelve words hidden behind Reveal the seed phrase" width="1040" height="800"></a>
</figure>

## Add Bitcoin

You can add Bitcoin now or during the swap setup.

To add it now, open the **Wallet** tab.
You can also click the balance at the left of the status bar.
Click **Copy address** under **Your Bitcoin address**.
Send Bitcoin to that address from your other wallet, then wait for the balance to update.

<figure>
<a href="/screenshots/wallet-page.webp"><img src="/screenshots/wallet-page.webp" alt="The Wallet tab with the Bitcoin balance and Your Bitcoin address with Copy address" width="1040" height="800"></a>
</figure>

## Open the swap site

A new wallet shows **Your first swap** at the top of the **Swap** tab.
It has three steps: **Open the swap site**, **Enter an amount** and **Confirm in the popup**.
A solid border and a filled number mark the step that you are on.
The steps show while the wallet has no swap on the tab and none in **History**.

The **Swap sites** table under the steps lists the sites where you can start a swap.
Click **Open site** next to `atomic.orangefren.com`.
If the site is open already, its status is **Connected**, and **Swap** brings its tab to the front.
To use a site that is not in the list, [add it](/sites-and-extension#connect-a-site).

<figure>
<a href="/screenshots/swap-first-steps.webp"><img src="/screenshots/swap-first-steps.webp" alt="The Swap tab with Your first swap: step 1, Open the swap site, is marked. Under it, the Swap sites table with Open site for atomic.orangefren.com" width="1040" height="800"></a>
</figure>

## Enter the amount

On the site, the extension's swap form shows **You pay** and **You receive**.

1. Enter the Bitcoin amount under **You pay**, or click one of the amounts under the field.
   The amount includes the Bitcoin network fee.
2. If the form shows **Solve CAPTCHA**, click it and complete the CAPTCHA.
3. Click **Continue in extension**.

The extension opens its popup window.
The form shows **Continue in Eigenwallet** until the setup ends.
Click **Open extension** to bring the popup back to the front, or **Cancel** to stop the setup.

You answer the steps of the setup only in the popup window.
In the wallet tab, the row of the site on the **Swap** tab shows **Setting up a swap** and **Finish in popup** until the setup ends.
Step 3 of **Your first swap** also shows **Finish in popup**.
Click it to bring the popup back to the front.

<figure>
<a href="/screenshots/swap-setup-tab.webp"><img src="/screenshots/swap-setup-tab.webp" alt="The Swap tab while a swap sets up: step 3, Confirm in the popup, is marked and has Finish in popup. The row of atomic.orangefren.com shows Setting up a swap and Finish in popup, and the buttons of the other sites are off" width="1040" height="800"></a>
</figure>

## Enter your addresses

The popup shows the steps **Addresses**, **Deposit**, and **Offer** at the top.
The first step asks **Where should the XMR go?**

1. Paste your Monero address under **Monero receive address**.
   A green check mark shows when the address is valid.
2. Under **Bitcoin refund address**, keep **Extension wallet**.
   To get a refund to another wallet, select **Enter another address** and paste a Bitcoin address.
3. Click **Continue**, or press Enter.

If the popup shows **Initiated on**, make sure that it names your swap site.
The popup shows this line for sites that you [added](/sites-and-extension#connect-a-site).

<figure>
<a href="/screenshots/swap-addresses.webp"><img src="/screenshots/swap-addresses.webp" alt="The popup window's Addresses step, with the Monero receive address field and the Bitcoin refund address options" width="420" height="760"></a>
</figure>

## Send the deposit

The popup shows this step only when your wallet has too little Bitcoin for the swap.
**Send the deposit now** lists **Current balance**, **Pending**, **Swap**, and **Still missing**.

1. Send at least the **Still missing** amount to the **Deposit address**.
2. Click **I sent the funds** to check the wallet for the deposit.

When the wallet can pay for the swap, the popup goes to the next step by itself.
To change the addresses, click **Back**.

## Accept the offer

The popup shows **Negotiating the final offer** while the maker prepares the offer.
Then **Swap offer** shows the offer and the time that it stays valid.

1. Check **You send** and **You receive**.
2. Make sure that **Monero receiving addresses** shows your Monero address.
   If you entered a refund address, **Bitcoin refund address** shows it.
3. Click **Start swap** to accept the offer and lock your Bitcoin.

**Start swap** works after the popup has had the focus for one second.
**Cancel** declines the offer, and no Bitcoin is locked.

<figure>
<a href="/screenshots/swap-offer.webp"><img src="/screenshots/swap-offer.webp" alt="The popup window's Swap offer step, with the amounts, the Monero receiving address and the Start swap button" width="420" height="760"></a>
</figure>

When the swap starts, the wallet tab shows **Swap started!**.
Click **Download backup** to save your swap data.
The file includes your seed phrase, so keep it private.
See [backups](/wallet).

## Follow the swap

The popup closes, and the swap shows on the **Swap** tab under **Your swaps**.
The swap site shows only **Swap has been started**, not the swap.

The swap card shows the amounts and an estimate of the time left.
Its steps are **You lock Bitcoin**, **Seller locks Monero**, **Seller redeems Bitcoin**, and **You redeem Monero**.
Click the arrow in the card's header to see the current step and its transactions.
**History** lists the swap as **In progress** while it runs.
The status bar shows the open swaps after the balance, for example **One swap running**.
Click it to see the list of **Open swaps**.

<figure>
<a href="/screenshots/swap-running.webp"><img src="/screenshots/swap-running.webp" alt="A running swap card: the amounts, about 24 minutes left, the Monero lock with 3 of 10 confirmations, and the four swap steps" width="666" height="446"></a>
</figure>

You can close the site and the wallet tab, but keep Firefox running.
If Firefox closes, start it again promptly so the extension can resume the swap.
Missing a refund deadline can cost you the Bitcoin in the swap.

### Suspend and resume a swap

1. To suspend a swap, click **Suspend swap** (the stop button) in its card's header.
2. To keep the swap stopped after Firefox starts again, select **Don't auto resume on startup**.
3. Click **Suspend**.
   This stops the swap without cancelling or refunding it.

While a swap is suspended, the extension does nothing for it, also not for a refund.
**History** lists it as **Paused**.
To go on, click **Resume swap** (the play button) in its card, or **Resume** next to the swap on the **Swap** tab.

## Finish

When the card shows **Completed**, the Monero transfer has been sent.
The card shows the amount under **Received** and the **Redeem transaction**.
Check your Monero wallet, then click **Done**.

**Done** removes the card from the **Swap** tab.
The swap stays in **History**, where **View details** shows its amounts and transactions.
If the swap ended with a refund, the card shows **Refunded** instead of **Completed**.

<figure>
<a href="/screenshots/swap-complete.webp"><img src="/screenshots/swap-complete.webp" alt="The swap card marked Completed, with the Monero received, the redeem transaction and the Done button" width="666" height="446"></a>
</figure>
