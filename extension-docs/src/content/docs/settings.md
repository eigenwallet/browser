---
title: Settings
description: Change the theme, the Bitcoin, Monero and sync servers, the swap options and the wallet, and manage the wallet engine.
section: Reference
order: 1
nav: Settings
---

To open Settings, click the gear icon at the right end of the tab row.
To go back to the **Swap** tab, click **Home** at the left, or click the gear icon again.

Settings has the tabs **Appearance**, **Bitcoin**, **Monero**, **Sync servers**, **Swap**, **Sites**, **Wallet** and **Engine**.
Each tab lists its settings, one per row, with a short help text.

The node lists, the sync servers and the **Swap** settings each have a **Reset**.
It restores the default of that setting only.
It is greyed out while the setting has its default value.

Some settings apply only after the wallet engine restarts.
Their help text ends with the link **Restart on the Engine tab**.
After you change one, it shows **Restart to apply** until you [restart the engine](#restart-wallet-engine).

The items of the status bar at the bottom of the window also open Settings:
**Bitcoin** and **Monero** open their tabs, **Sync** or **State** opens **Sync servers**, and **Engine** opens **Engine**.

## Appearance

**Theme** is **System**, **Light** or **Dark**.
**System** follows the light or dark mode of your device.
The default is **Light**.
The theme applies to the extension window and its popup window.
The swap form on websites stays dark.

### Setup tips

While the extension is not pinned to the toolbar, or not allowed in private windows, **Appearance** starts with **Finish setting up Eigenwallet**.
It has one tip for each open step:

- **Pin to your toolbar**: open the browser's Extensions menu, select the gear next to Eigenwallet, then choose **Pin to Toolbar**.
- **Allow in private windows**: open `about:addons`, select **Eigenwallet**, and set **Run in Private Windows** to **Allow**.
  See [private windows](/private-windows).

A dot on the gear icon and on the **Appearance** tab shows that a tip is open.
A tip goes away when the browser reports the step as done.

## Bitcoin and Monero nodes

| Tab | Setting | What it is for |
| --- | --- | --- |
| **Bitcoin** | **Bitcoin Esplora nodes** | The Bitcoin wallet reads its balance and transactions from these servers and sends its transactions through them. |
| **Monero** | **Monero daemons** | A swap checks the maker's Monero lock and sends the Monero to you through these nodes. |

Each list has one row per URL.
A row shows a dot and the state of its URL:

- **Checking…**: the extension asks the node now.
- **reachable**: the node answered.
- **Not reachable**: the node did not answer. Hold the pointer over the words to see the error.

Beside the title, a count says how many nodes answer, for example **7 of 8 reachable**.
The status bar shows the same counts.

To change a list:

- To add a node, type its URL in the field under the list, then click **Add** or press Enter.
  The URL must start with `http://` or `https://`, and it cannot be in the list already.
  A new URL goes to the end of the list.
- To remove a node, click the trash icon of its row.
- To ask every node again now, click **Test all**.

The wallet tries the nodes in the order of the list, from the top.
On the **Monero** tab, the field suggests known Monero nodes while you type.

A change of the Monero nodes applies at once.
A change of the Bitcoin nodes applies only after a [restart of the engine](#restart-wallet-engine).
The wallet reads them when it is created, restored, or reopened.
Until the restart, the **Bitcoin** tab shows **Restart to apply** beside the title of the list.

The default nodes work in the extension.
A node that you add must accept requests from browser extensions, and many public Monero nodes do not.

<figure>
<a href="/screenshots/settings-monero.webp"><img src="/screenshots/settings-monero.webp" alt="Settings, Monero tab: the Monero daemons list with 7 of 8 reachable, one row Not reachable, the Add field, Add and Test all" width="1040" height="800"></a>
</figure>

## Sync servers

The sync servers store encrypted copies of the swap data of your wallet.
A wallet that you restore from its seed phrase gets its swaps back from them.

Each row shows **synced** when the server has every change of this wallet, and **Not synced** when it does not.
Beside the title, **Synced** shows that every server has every change; otherwise a count shows how many do.
Add and remove servers as in the node lists.

This setting applies when the wallet is created, restored, or reopened, so it needs a [restart](#restart-wallet-engine).
For the details of each server, see the **Sync** section of [Diagnostics](#diagnostics).

## Swap

These settings need a [restart](#restart-wallet-engine).

- **Monero lock confirmations**: how many confirmations the maker's Monero lock needs before the swap continues.
  Choose 3, 5, 7 or 10 blocks. The default is 5 blocks.
- **On-chain backup**: when it is on, each new swap stores an encrypted backup of its data on the Bitcoin chain.
  With it, the swap can be restored from the seed phrase alone.
  The backup costs about $1.50 per swap.
  It applies to swaps that start after the restart. The default is on.

## Sites

The **Sites** tab lists the swap sites and their access to your wallet.
See [Site access](/sites-and-extension#manage-access).

## Wallet

### Bitcoin wallet

- **Fast sync** asks the Bitcoin servers about the addresses that the wallet already uses.
  It finds new payments to these addresses and spends from them.
  The refresh button on the **Wallet** tab does the same.
- **Full scan** searches the chain for all addresses of the wallet, up to 20 unused addresses past the last used one.
  Use it when the balance misses a transaction that a fast sync does not find.
  It takes longer. While it runs, the button says **Scanning…**.

A wallet restored from its seed phrase does a full scan when it opens for the first time.

### Download backup file

**Download** saves a backup file of this wallet.
The row is marked **Secret**: the file holds the seed phrase.
See [Download a backup](/wallet#download-a-backup).

### Close wallet

**Close wallet** restarts the engine without opening a wallet.
Use it to restore a backup file or to open another wallet.
The [wallet setup](/wallet-setup) starts again.
Unfinished swaps pause until you open this wallet again, and their refund deadlines keep running.

## Engine

The **Engine** tab shows a card with the state of the wallet engine:

- **Running** or **Stopped**. The dot of the **Engine** tab and of the status bar shows the same state.
- The open wallet, for example **Wallet 7f3a91c2 open**, or **No wallet open**, and the memory that the engine uses.
  When the engine stopped, the card shows the reason.
- The version of the extension, and under it the core version and the commit.

### Restart wallet engine

**Restart wallet engine** restarts the engine and reopens the selected wallet.
It applies changed Bitcoin nodes, sync servers, lock confirmations and the on-chain backup.
Changed Monero nodes need no restart.
Running swaps continue when the wallet is open again.

While a changed setting waits for a restart, the tab shows **Waiting for a restart:** and the names of these settings.
The **Restart wallet engine** button is then filled.

<figure>
<a href="/screenshots/settings-engine.webp"><img src="/screenshots/settings-engine.webp" alt="Settings, Engine tab: the engine is Running with the open wallet, Restart wallet engine and Diagnostics, and Waiting for a restart: Bitcoin Esplora nodes, Monero lock confirmations" width="1040" height="800"></a>
</figure>

## Diagnostics

To open Diagnostics, click **Diagnostics** on the **Engine** tab.
To go back, click **Settings** at the left of the tab row.

Diagnostics has one tab per section.
The dot of a tab shows the state of its section.

| Section | What it shows |
| --- | --- |
| **Overview** | The wallet engine and the state of the other sections. Click a row to open its section. |
| **Maker** | The connection to the maker, and whether it sent a quote. |
| **Sync** | The state of each sync server and the list of synchronized changes. |
| **Backups** | The on-chain backup of each swap, for example **Published, not confirmed** or **Confirmed**. |
| **Storage** | The browser storage that the wallet uses, the stored documents, the log storage, and problems with swap data. |
| **Log** | The log of the engine and of the extension pages. |
| **Crashes** | The engine crashes, with **Copy crash report** for each, and **Clear crash history**. |
| **Build** | The release, the core version, the Git commit and the engine wasm hash, each with **Copy**. |

<figure>
<a href="/screenshots/diagnostics.webp"><img src="/screenshots/diagnostics.webp" alt="Diagnostics, Overview: the wallet engine, Maker, Sync, Backups, Storage and Crashes, each with its state" width="1040" height="800"></a>
</figure>

### Read the log

The log keeps its lines in the extension's storage.
It stays readable after a browser restart and while the engine is stopped.
New lines show at the bottom, and the view follows them until you scroll up.

- To search, type in **Search message, target, fields**.
- To choose the levels, use the level menu. It shows how many errors and warnings the log has.
  By default, it shows all levels except trace.
- To choose where the lines come from, use the origin menu: **All origins**, **Engine** or **JS**.
- The two toggle buttons at the end of the row are **Fold repeats** and **Follow new lines**. Hold the pointer over a button to see its name.
  **Fold repeats** shows repeated lines as one row. **Follow new lines** scrolls to each new line.
  A toggle that is on is filled.
- Click the arrow at the start of a line to show its details.

To copy lines, select them: click a line, Shift-click for a range, and Cmd-click or Ctrl-click to add one line.
Then click **Copy** or press Cmd+C or Ctrl+C.
Under the log, **Copy … shown lines** copies all lines that the filters show, and **Save .txt** saves them as a text file.
The log fills the page, so these buttons are always in view.

<figure>
<a href="/screenshots/diagnostics-log.webp"><img src="/screenshots/diagnostics-log.webp" alt="Diagnostics, Log: the search field, the level and origin menus, the fold and follow toggles, and log lines" width="1040" height="800"></a>
</figure>

Review the log before you share it.
It can contain addresses, transaction IDs and other details of your swaps.
