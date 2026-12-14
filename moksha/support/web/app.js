import { Inbox } from "./client.js";
const $ = (id) => document.getElementById(id);
function el(tag, cls = "", text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  bolt: "M14 2 4 14h7l-1 8 10-13h-7z",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  panel: "M3 4h18v16H3zM15 4v16",
  send: "M3 3l19 9-19 9 3-9zM6 12h15",
  close: "M6 6l12 12M6 18 18 6",
  back: "M20 12H4m7-7-7 7 7 7",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  bell: "M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 20q2 3 4 0M12 2v1",
  file: "M6 3h8l5 5v13H6zM14 3v6h5M9 13h7M9 17h5",
  download: "M12 2v13m-5-5 5 5 5-5M4 16v5h16v-5",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  go: "M9 6l6 6-6 6",
};
function icon(name) {
  const i = el("i");
  i.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    paths[name] +
    '"/></svg>';
  return i;
}
document
  .querySelectorAll("[data-icon]")
  .forEach((i) => i.replaceWith(icon(i.dataset.icon)));
const colors = [
  "#ffdac5",
  "#dde4ff",
  "#c6ebdc",
  "#ffdfab",
  "#e8d6fa",
  "#ffd6df",
  "#cfe8ff",
  "#deecc1",
];
const ink = [
  "#cc4e20",
  "#485bb3",
  "#267863",
  "#a66b12",
  "#8147af",
  "#b8406c",
  "#3574ab",
  "#5a802c",
];
const peerId = /^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/;
function threadLabel(id) {
  if (peerId.test(id)) return id.slice(0, 10) + "…" + id.slice(-7);
  const a =
    "Amber Arctic Azure Cedar Coral Copper Dune Fern Flint Hazel Jade Lake Lilac Lunar Maple Mist Moss Nova Olive Onyx Opal Pearl Pine River Sage Sand Silver Sky Solar Stone Violet Willow".split(
      " ",
    );
  const b =
    "Badger Bear Bird Cat Crane Deer Dove Elk Falcon Finch Fox Gecko Hare Hawk Heron Koala Lion Lynx Moth Orca Otter Owl Panda Robin Seal Shark Sparrow Swan Tiger Turtle Wolf Wren".split(
      " ",
    );
  return (
    a[parseInt(id.slice(0, 2), 16) % 32] +
    " " +
    b[parseInt(id.slice(2, 4), 16) % 32]
  );
}
function avatar(id) {
  const digit = peerId.test(id)
    ? (i) => id.charCodeAt(id.length - 1 - i) % 16
    : (i) => parseInt(id[i], 16);
  const n = digit(4) % 8,
    node = el("span", "avatar");
  let shape = "";
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 5; x++) {
      const block = digit(5 + y * 3 + Math.min(x, 4 - x));
      if (block > 6)
        shape +=
          '<rect x="' +
          (x * 5 + 2) +
          '" y="' +
          (y * 5 + 2) +
          '" rx="1" width="5.1" height="5.1"/>';
    }
  node.innerHTML =
    '<svg viewBox="0 0 29 29" aria-hidden="true"><rect width="29" height="29" rx="15" fill="' +
    colors[n] +
    '"/><g transform="translate(2.9 2.9) scale(.8)" fill="' +
    ink[n] +
    '">' +
    shape +
    "</g></svg>";
  return node;
}
function button(text, run, cls = "") {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = run;
  return b;
}
const time = (s) =>
  new Date(s * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
const date = (s) =>
  new Date(s * 1000).toLocaleDateString([], {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
const today = (s) => date(s) === date(Date.now() / 1000);
const short = (s) =>
  today(s)
    ? time(s)
    : new Date(s * 1000).toLocaleDateString([], {
        day: "numeric",
        month: "short",
      });
const size = (n) =>
  n > 1048576
    ? (n / 1048576).toFixed(1) + " MiB"
    : Math.ceil(n / 1024) + " KiB";
const summary = (m) =>
  ({
    log: "Diagnostic log · " + size(m.size),
    report: "Health report",
    request: "Health report requested",
    decline: "Health report declined",
  })[m.kind] || m.body;
const inbox = new Inbox(render, notify);
const scroll = $("scroll"),
  draft = $("draft"),
  modal = $("modal");
let selected,
  onlyUnread = false,
  historyKey = "",
  match = 0,
  toastTimer,
  alerts = localStorage.getItem("notifications") === "on";
const draftKey = (thread) => "reply-" + thread;
function toast(text) {
  clearTimeout(toastTimer);
  $("toast").hidden = false;
  $("toast").textContent = text;
  toastTimer = setTimeout(() => ($("toast").hidden = true), 4200);
}
function choose(id) {
  document.body.classList.add("detail");
  if (id !== selected) void inbox.select(id);
  else if (atBottom()) void inbox.read();
}
function threadList() {
  const query = $("query").value.trim();
  const exactPeer = /^12D3KooW[a-z0-9]{44}$/i.test(query);
  const q = query.toLowerCase();
  const list = $("threads"),
    pos = list.scrollTop,
    focus = document.activeElement?.dataset.thread;
  list.replaceChildren();
  const unread = inbox.threads.reduce((a, t) => a + t.unread, 0);
  document.title = (unread ? "(" + unread + ") " : "") + "Inbox · Eigenwallet";
  $("total").textContent = inbox.threads.length || "";
  $("unread").querySelector("span").textContent = unread || "";
  for (const { thread: id, last, unread } of inbox.threads) {
    if (onlyUnread && !unread) continue;
    const preview = (last.role === "developer" ? "You · " : "") + summary(last);
    const peer = peerId.test(id);
    const label = threadLabel(id);
    const matches = exactPeer
      ? id === query
      : preview.toLowerCase().includes(q) ||
        (peer
          ? id.includes(query)
          : label.toLowerCase().includes(q) || id.includes(q));
    if (!matches) continue;
    const btn = button("", () => choose(id), "thread" + (unread ? " new" : ""));
    btn.dataset.thread = id;
    btn.setAttribute("aria-current", String(id === selected));
    const text = el("div", "summary"),
      when = el("span", "when", short(last.created));
    const sender = el("strong", peer ? "peer" : "", label);
    if (peer) {
      sender.title = id;
      sender.setAttribute("aria-label", "Peer ID " + id);
    }
    text.append(sender, el("small", "", preview));
    if (unread) when.append(el("b", "count", unread));
    btn.append(avatar(id), text, when);
    list.append(btn);
    if (id === focus) btn.focus({ preventScroll: true });
  }
  if (!list.children.length)
    list.append(
      el(
        "p",
        "",
        q
          ? "No matching conversations"
          : onlyUnread
            ? "All caught up"
            : inbox.ready
              ? "No conversations yet"
              : "Connecting to inbox…",
      ),
    );
  list.scrollTop = pos;
}
function show(title, ...nodes) {
  $("title").textContent = title;
  $("content").replaceChildren(...nodes);
  modal.showModal();
}
function health(body) {
  const view = el("div", "health");
  const raw = el("pre", "", body);
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return raw;
  }
  if (!data?.engine || !data?.sync) return raw;
  const metric = (label, value, attention = false) => {
    if (!["string", "number"].includes(typeof value)) return;
    const row = el("div", attention ? "attention" : "");
    row.append(el("small", "", label), el("strong", "", String(value)));
    view.append(row);
  };
  metric("Version", data.version);
  metric("Engine", data.engine.phase, data.engine.phase === "dead");
  metric("Crash reports", data.engine.crashes, data.engine.crashes > 0);
  const memory = data.engine.memory?.latestBytes;
  if (typeof memory === "number") metric("Engine memory", size(memory));
  metric("Active swaps", data.swaps?.active);
  metric("Failed swaps", data.swaps?.failed, data.swaps?.failed > 0);
  metric(
    "Maker",
    data.maker?.subscription,
    data.maker?.subscription === "failed",
  );
  metric("Sync", data.sync.state, data.sync.state === "Failed");
  metric(
    "Unhealthy servers",
    data.sync.servers?.unhealthy,
    data.sync.servers?.unhealthy > 0,
  );
  metric("Backup retries", data.backups?.retrying, data.backups?.retrying > 0);
  metric(
    "Storage issues",
    data.storage?.engine?.swapIssues,
    data.storage?.engine?.swapIssues > 0,
  );
  const details = el("details");
  details.append(el("summary", "", "View original report"), raw);
  view.append(details);
  return view;
}
function attachment(message) {
  const log = message.kind === "log";
  const node = log
    ? el("a", "card")
    : button(
        "",
        () =>
          show(
            "Health report",
            el(
              "small",
              "",
              threadLabel(selected) +
                " · " +
                date(message.created) +
                " · " +
                time(message.created),
            ),
            health(message.body),
          ),
        "card",
      );
  const info = el("div");
  info.append(
    el("strong", "", log ? "Diagnostic log" : "Health report"),
    el(
      "small",
      "",
      (log ? size(message.size) + " · " : "") + date(message.created),
    ),
  );
  if (log) {
    node.href = "/logs/" + message.id;
    node.download = "diagnostic-" + message.id + ".log";
    if (Date.now() / 1000 - message.created >= 30 * 86400) {
      node.removeAttribute("href");
      info.append(el("small", "", "Expired"));
    }
  }
  node.append(
    icon(log ? "file" : "pulse"),
    info,
    icon(log ? "download" : "go"),
  );
  return node;
}
function atBottom() {
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 45;
}
function seen() {
  $("jump").hidden = atBottom();
  if (
    !document.hidden &&
    document.hasFocus() &&
    atBottom() &&
    $("chat").offsetWidth &&
    !modal.open
  )
    void inbox.read();
}
function bottom() {
  scroll.scrollTop = scroll.scrollHeight;
  seen();
}
function timeline(changed) {
  const msgs = inbox.messages,
    key = [
      selected,
      msgs[0]?.id,
      msgs.at(-1)?.id,
      inbox.hasOlder,
      inbox.loading,
    ].join("-");
  if (key === historyKey) return;
  historyKey = key;
  const stick = changed || atBottom(),
    oldHeight = scroll.scrollHeight,
    oldTop = scroll.scrollTop;
  const history = $("history"),
    shared = $("shared");
  const oldFirst = history.querySelector("article")?.id;
  history.replaceChildren();
  shared.replaceChildren();
  if (inbox.hasOlder) {
    const b = button("Load earlier messages", async () => {
      b.disabled = true;
      try {
        await inbox.older();
      } catch {
        toast("Could not load earlier messages.");
        b.disabled = false;
      }
    });
    b.id = "older";
    history.append(b);
  }
  const replies = new Map(
    msgs.filter((m) => m.reply).map((m) => [m.reply, m.kind]),
  );
  let day = "";
  for (const m of msgs) {
    if (day !== date(m.created)) {
      day = date(m.created);
      history.append(el("div", "day", today(m.created) ? "Today" : day));
    }
    const mine = m.role === "developer";
    const article = el("article", mine ? "mine" : "");
    article.id = "msg-" + m.id;
    if (m.kind === "log" || m.kind === "report") {
      article.append(attachment(m));
      shared.prepend(attachment(m));
    } else {
      const bubble = el("div", "bubble", m.body);
      bubble.dir = "auto";
      article.append(bubble);
    }
    const state =
      m.kind === "request"
        ? ({ report: "Approved", decline: "Declined" }[replies.get(m.id)] ||
            "Awaiting approval") + " · "
        : "";
    article.append(el("div", "stamp", state + time(m.created)));
    history.append(article);
  }
  if (!shared.children.length)
    shared.append(el("p", "", "No files or reports in the loaded messages."));
  if (inbox.loading && !msgs.length)
    history.append(el("div", "day", "Loading…"));
  if (!changed && oldFirst && oldFirst !== "msg-" + msgs[0]?.id)
    scroll.scrollTop = oldTop + scroll.scrollHeight - oldHeight;
  else if (stick) bottom();
  else scroll.scrollTop = oldTop;
  if (!$("findbar").hidden) search(0);
}
function identity(id) {
  const peer = peerId.test(id);
  const label = peer ? "Peer ID" : "thread ID";
  const title = el("div");
  title.append(
    el("strong", "", peer ? "Verified Peer ID" : threadLabel(id)),
    el("code", "", id),
  );
  const copy = button("", async () => {
    try {
      await navigator.clipboard.writeText(id);
      toast(peer ? "Peer ID copied" : "Thread ID copied");
    } catch {
      toast("Could not copy. Select the address and copy it manually.");
    }
  });
  copy.title = "Copy " + label;
  copy.setAttribute("aria-label", copy.title);
  copy.append(icon("copy"));
  $("identity").replaceChildren(avatar(id), title, copy);
}
function render() {
  const changed = selected !== inbox.selected;
  if (changed) {
    selected = inbox.selected;
    $("panel").hidden = true;
    $("files").setAttribute("aria-pressed", "false");
    $("findbar").hidden = true;
    $("needle").value = "";
    if (modal.open) modal.close();
    if (selected) identity(selected);
    draft.value = sessionStorage.getItem(draftKey(selected)) || "";
  }
  const live = inbox.connected && !inbox.error;
  $("status").classList.toggle("live", live);
  $("status").textContent = live
    ? "Live"
    : inbox.ready
      ? "Reconnecting"
      : "Connecting";
  if (inbox.error) toast(inbox.error);
  $("chat").hidden = !selected;
  $("empty").hidden = !!selected;
  $("empty").querySelector("h2").textContent = inbox.error
    ? "Inbox unavailable"
    : inbox.ready
      ? "Ready for messages"
      : "Opening inbox…";
  $("empty").querySelector("p").textContent =
    inbox.error ||
    "When someone writes in the extension, their conversation will appear here.";
  threadList();
  if (selected) {
    timeline(changed);
    seen();
  }
  draft.disabled = inbox.sending;
  $("ask").disabled = inbox.sending;
  $("send").disabled = !draft.value.trim() || inbox.sending;
}
async function submit(body, kind) {
  const id = selected;
  try {
    if (!(await inbox.send(body.trim(), kind))) return;
    if (kind === "text") sessionStorage.removeItem(draftKey(id));
    if (id === selected) {
      if (kind === "text") {
        draft.value = "";
        edit();
      }
      modal.close();
      draft.focus();
      bottom();
    }
  } catch {
    toast("Reply not confirmed. Check the conversation before retrying.");
  }
}
function edit() {
  if (draft.value) sessionStorage.setItem(draftKey(selected), draft.value);
  else sessionStorage.removeItem(draftKey(selected));
  draft.rows = Math.min(8, Math.max(2, draft.value.split("\n").length));
  $("send").disabled = !draft.value.trim() || inbox.sending;
}
function search(step) {
  const q = $("needle").value.toLowerCase().trim();
  document
    .querySelectorAll(".match")
    .forEach((n) => n.classList.remove("match"));
  const hits = q
    ? inbox.messages.filter((m) => m.body.toLowerCase().includes(q))
    : [];
  if (hits.length) {
    match = (match + step + hits.length) % hits.length;
    const n = $("msg-" + hits[match].id);
    n.classList.add("match");
    n.scrollIntoView({ block: "center" });
  }
  $("hits").textContent = hits.length
    ? match + 1 + " / " + hits.length
    : q
      ? "No matches"
      : "";
}
function notify(row) {
  if (
    !alerts ||
    !document.hidden ||
    !window.Notification ||
    Notification.permission !== "granted"
  )
    return;
  const n = new Notification("New support message", {
    body: threadLabel(row.thread),
    tag: row.thread,
  });
  n.onclick = () => {
    window.focus();
    choose(row.thread);
    n.close();
  };
}
$("alerts").setAttribute("aria-pressed", String(alerts));
$("alerts").onclick = async () => {
  if (!window.Notification)
    return toast("Notifications are unavailable in this browser.");
  alerts = !alerts && (await Notification.requestPermission()) === "granted";
  localStorage.setItem("notifications", alerts ? "on" : "off");
  $("alerts").setAttribute("aria-pressed", String(alerts));
  toast("Desktop notifications " + (alerts ? "on" : "off"));
};
$("query").oninput = threadList;
for (const id of ["all", "unread"])
  $(id).onclick = () => {
    onlyUnread = id === "unread";
    $("all").setAttribute("aria-pressed", String(!onlyUnread));
    $("unread").setAttribute("aria-pressed", String(onlyUnread));
    threadList();
  };
$("back").onclick = () => document.body.classList.remove("detail");
$("jump").onclick = bottom;
scroll.onscroll = seen;
window.onfocus = seen;
$("files").onclick = () => {
  $("panel").hidden = !$("panel").hidden;
  $("files").setAttribute("aria-pressed", String(!$("panel").hidden));
};
$("closepanel").onclick = $("files").onclick;
$("find").onclick = () => {
  $("findbar").hidden = false;
  $("needle").focus();
};
$("prev").onclick = () => search(-1);
$("next").onclick = () => search(1);
$("needle").oninput = () => {
  match = 0;
  search(0);
};
$("done").onclick = () => {
  $("findbar").hidden = true;
  $("needle").value = "";
  search(0);
};
$("dismiss").onclick = () => modal.close();
$("quick").onclick = () =>
  show(
    "Quick replies",
    ...[
      "Thanks for letting me know. What did you see right before this happened?",
      "Could you attach the diagnostic log? Please preview it first and leave out any private information.",
      "Does this still happen after reopening the wallet tab?",
      "Thanks for confirming. I’ll look into this and reply here.",
    ].map((text) =>
      button(
        text,
        () => {
          draft.value += (draft.value ? "\n" : "") + text;
          modal.close();
          edit();
          draft.focus();
        },
        "card",
      ),
    ),
  );
$("ask").onclick = () => {
  const reason = el("textarea");
  reason.rows = 4;
  reason.maxLength = 16000;
  reason.value =
    "Could you share a health report so I can check the engine and sync status?";
  const request = button(
    "Send request",
    async () => {
      if (!reason.value.trim()) return;
      request.disabled = true;
      await submit(reason.value, "request");
      request.disabled = false;
    },
    "primary",
  );
  show(
    "Request a health report",
    el(
      "p",
      "",
      "The user can review the exact report before sharing it or decline. No logs or wallet keys are included.",
    ),
    reason,
    request,
  );
  reason.focus();
};
draft.oninput = edit;
$("composer").onsubmit = (e) => {
  e.preventDefault();
  void submit(draft.value, "text");
};
draft.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
};
document.onkeydown = (e) => {
  if (modal.open) return;
  if (e.key === "Escape") {
    $("done").click();
    if (!$("panel").hidden) $("closepanel").click();
  }
  if (e.key === "/" && !["TEXTAREA", "INPUT"].includes(e.target.tagName)) {
    e.preventDefault();
    $("query").focus();
  }
};
inbox.start().catch((e) => {
  inbox.error = e.message;
  render();
});
