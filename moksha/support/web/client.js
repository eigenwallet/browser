const headers = { "Content-Type": "application/json", "X-Inbox": "1" };
export async function connect() {
  if (location.hash) {
    const token = location.hash.slice(1);
    window.history.replaceState(null, "", "/");
    const response = await fetch("/session", {
      method: "POST",
      headers,
      body: JSON.stringify({ token }),
    });
    if (!response.ok) throw Error("Open the inbox with moksha-inbox web.");
  }
}
async function call(action, args = {}) {
  const response = await fetch("/api", {
    method: "POST",
    headers,
    body: JSON.stringify({ action, ...args }),
    signal: AbortSignal.timeout(30000),
  });
  if (response.status === 401)
    throw Error("Open the inbox with moksha-inbox web.");
  if (!response.ok) throw Error("Unable to reach the inbox. Reconnecting…");
  const data = await response.json();
  if (data.error) throw Error(data.error);
  return data.result;
}
export class Inbox {
  threads = [];
  messages = [];
  selected = null;
  connected = false;
  sending = false;
  loading = false;
  hasOlder = false;
  revision = 0;
  constructor(render, notify) {
    this.render = render;
    this.notify = notify;
  }
  async start() {
    await connect();
    this.events = new EventSource("/events");
    this.events.onmessage = () => {
      this.connected = true;
      this.refresh();
    };
    this.events.onerror = () => {
      this.connected = false;
      this.render();
    };
    await this.refresh();
  }
  async refresh() {
    if (this.busy) {
      this.dirty = true;
      return;
    }
    this.busy = true;
    try {
      const rows = await call("threads");
      if (this.ready) {
        for (const row of rows) {
          const previous = this.threads.find((t) => t.thread === row.thread);
          if (
            row.unread &&
            row.last.role === "user" &&
            (!previous || previous.last.id < row.last.id)
          )
            this.notify(row);
        }
      }
      this.threads = rows;
      this.ready = true;
      const active = rows.find((t) => t.thread === this.selected);
      if (!active) await this.select(rows[0]?.thread ?? null);
      else if (
        !this.loading &&
        active.last.id !== (this.messages.at(-1)?.id ?? 0)
      ) {
        const thread = this.selected,
          rev = this.revision;
        let after = this.messages.at(-1)?.id ?? 0;
        do {
          const page = await call("history", { thread, before: 0, after });
          if (rev !== this.revision || !page.length) break;
          this.messages.push(...page);
          if (!after) this.hasOlder = page.length === 60;
          after = page.at(-1).id;
        } while (after < active.last.id);
      }
      this.error = null;
    } catch (e) {
      this.error = e.message;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.refresh(), 5000);
    } finally {
      this.busy = false;
      this.render();
      if (this.dirty) {
        this.dirty = false;
        void this.refresh();
      }
    }
  }
  async select(thread) {
    const rev = ++this.revision;
    this.selected = thread;
    this.messages = [];
    this.hasOlder = false;
    this.loading = !!thread;
    this.render();
    if (!thread) return;
    try {
      const page = await call("history", { thread, before: 0, after: 0 });
      if (this.revision !== rev) return;
      this.messages = page;
      this.hasOlder = page.length === 60;
    } catch (e) {
      if (this.revision === rev) this.error = e.message;
    } finally {
      if (this.revision === rev) {
        this.loading = false;
        this.render();
      }
    }
  }
  async older() {
    if (this.loading || !this.hasOlder) return;
    const rev = this.revision;
    this.loading = true;
    try {
      const page = await call("history", {
        thread: this.selected,
        before: this.messages[0].id,
        after: 0,
      });
      if (this.revision !== rev) return;
      this.messages.unshift(...page);
      this.hasOlder = page.length === 60;
    } finally {
      if (this.revision === rev) {
        this.loading = false;
        this.render();
        void this.refresh();
      }
    }
  }
  async read() {
    const row = this.threads.find((t) => t.thread === this.selected);
    const id = this.messages.at(-1)?.id;
    if (!row?.unread || !id || this.reading === id) return;
    this.reading = id;
    try {
      await call("read", { thread: this.selected, id });
      if (id === row.last.id) {
        row.unread = 0;
        this.render();
      }
    } catch {
      this.reading = null;
    }
  }
  async send(body, kind = "text") {
    if (!body.trim() || this.sending || !this.selected) return false;
    const thread = this.selected;
    if (
      this.pending?.thread !== thread ||
      this.pending.body !== body ||
      this.pending.kind !== kind
    ) {
      this.pending = {
        thread,
        body,
        kind,
        key: crypto.randomUUID().replaceAll("-", ""),
      };
    }
    this.sending = true;
    this.render();
    try {
      await call("send", this.pending);
      this.pending = null;
      await this.refresh();
      return true;
    } finally {
      this.sending = false;
      this.render();
    }
  }
}
