import {
  Alert,
  Badge,
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  AttachFile,
  ChatBubbleOutline,
  Close,
  HealthAndSafetyOutlined,
  Send,
} from "@mui/icons-material";
import { useCallback, useEffect, useRef, useState } from "react";
import { supportPeerId } from "@/engine-client/supportPeer";
import { useBrowserSelector } from "@/state/store";
import { selectWallet } from "@/state/walletSlice";
import { localLogArchive } from "@/engine-client/logArchive";
import { extensionApi } from "@/shared/lib/extensionApi";
import { allowChat, history, send, upload, type Message } from "./api";
import LogPreview from "./LogPreview";
import HealthReview from "./HealthReview";

export default function SupportChat() {
  const peerId = useBrowserSelector(selectWallet)?.peer_id;
  if (!peerId) return null;
  return <WalletChat key={peerId} peerId={peerId} />;
}

function WalletChat({ peerId }: { peerId: string }) {
  const enabledKey = `moksha:support:${peerId}:enabled`;
  const draftKey = `moksha:support:${peerId}:draft`;
  const readKey = `moksha:support:${peerId}:read`;
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState<boolean>();
  const [draft, setDraft] = useState("");
  const [read, setRead] = useState(0);
  const [denied, setDenied] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [review, setReview] = useState<{ request?: Message }>();
  const [answered, setAnswered] = useState<number[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { messages, status, refresh } = useConversation(
    peerId,
    enabled === true,
    open,
  );
  const latest = messages.at(-1)?.id ?? 0;
  const unread = messages.filter(
    (m) => m.role === "developer" && m.id > read,
  ).length;
  const replies = new Set([...answered, ...messages.map((m) => m.reply)]);

  useEffect(() => {
    let active = true;
    async function restore() {
      const stored = await extensionApi().storage.local.get([
        enabledKey,
        draftKey,
        readKey,
      ]);
      if (!active) return;
      setEnabled(stored[enabledKey] === true);
      if (typeof stored[draftKey] === "string") setDraft(stored[draftKey]);
      if (typeof stored[readKey] === "number") setRead(stored[readKey]);
    }
    const events = extensionApi()?.storage?.onChanged;
    function changed(changes: unknown, area: string) {
      if (area !== "local" || !changes || typeof changes !== "object") return;
      const updates = changes as Record<string, { newValue?: unknown }>;
      if (enabledKey in updates) {
        const connected = updates[enabledKey].newValue === true;
        setEnabled(connected);
        if (!connected) setReview(undefined);
      }
      const lastRead = updates[readKey]?.newValue;
      if (typeof lastRead === "number") setRead(lastRead);
    }
    events?.addListener(changed);
    void restore().catch(() => setStorageError(true));
    return () => {
      active = false;
      events?.removeListener(changed);
    };
  }, [enabledKey, draftKey, readKey]);

  async function connect(value: boolean) {
    try {
      if (value && !(await allowChat())) {
        setDenied(true);
        return;
      }
      if (value && (await supportPeerId()) !== peerId) return;
      setDenied(false);
      await extensionApi().storage.local.set({ [enabledKey]: value });
      setEnabled(value);
    } catch {
      setStorageError(true);
    }
  }

  function edit(value: string) {
    setDraft(value);
    void extensionApi()
      .storage.local.set({ [draftKey]: value })
      .catch(() => setStorageError(true));
  }

  const markRead = useCallback(
    (id: number) => {
      setRead(id);
      void extensionApi()
        .storage.local.set({ [readKey]: id })
        .catch(() => setStorageError(true));
    },
    [readKey],
  );

  useEffect(() => {
    const node = list.current;
    if (!open || !node || !follow.current || review) return;
    node.scrollTop = node.scrollHeight;
    if (latest > read) markRead(latest);
  }, [open, latest, read, review, markRead]);

  function sent(request?: Message) {
    if (request) setAnswered((ids) => [...ids, request.id]);
    setReview(undefined);
    follow.current = true;
    refresh();
  }

  async function submit(request?: Message) {
    if (sending || (!request && !draft.trim())) return;
    setSending(true);
    setFailed(false);
    try {
      if (request) {
        await send(peerId, "decline", "Health report declined", request.id);
      } else {
        await send(peerId, "text", draft.trim());
        edit("");
      }
      sent(request);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <Tooltip title="Developer chat">
        <IconButton
          color="inherit"
          aria-label={
            unread ? `Developer chat, ${unread} unread` : "Developer chat"
          }
          onClick={() => {
            follow.current = true;
            setOpen(true);
          }}
        >
          <Badge badgeContent={unread} color="primary">
            <ChatBubbleOutline fontSize="small" />
          </Badge>
        </IconButton>
      </Tooltip>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        aria-labelledby="support-title"
        sx={{
          "& .MuiDialog-container": {
            justifyContent: "flex-end",
            alignItems: "flex-end",
          },
        }}
        slotProps={{
          paper: {
            sx: {
              m: { xs: 0, sm: 2 },
              width: { xs: "100%", sm: 420 },
              height: { xs: "100dvh", sm: 650 },
              maxHeight: { xs: "100dvh", sm: "calc(100dvh - 32px)" },
              borderRadius: { xs: 0, sm: 3 },
            },
          },
        }}
      >
        <Stack
          direction="row"
          alignItems="center"
          sx={{ px: 2, py: 1.5, gap: 1 }}
        >
          <ChatBubbleOutline color="primary" />
          <Box sx={{ flex: 1 }}>
            <Typography id="support-title" variant="subtitle1" fontWeight={600}>
              Developer chat
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {enabled ? status : "Direct support"}
            </Typography>
          </Box>
          {enabled && (
            <Button
              size="small"
              disabled={sending}
              onClick={() => void connect(false)}
            >
              Pause
            </Button>
          )}
          <IconButton aria-label="Close chat" onClick={() => setOpen(false)}>
            <Close />
          </IconButton>
        </Stack>
        {storageError && (
          <Alert severity="error">
            Chat storage is unavailable. Changes may not persist.
          </Alert>
        )}
        {enabled === false && (
          <Stack spacing={2} sx={{ m: "auto", p: 3, overflowY: "auto" }}>
            <Typography variant="h6">Talk to the developer</Typography>
            <Typography variant="body2">
              Connecting shares this wallet’s libp2p peer ID with
              support.eigenwallet.org. Makers see the same ID during swaps, so
              the developer could link this chat to your swaps. Restoring the
              same wallet restores access to this conversation.
            </Typography>
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
              {peerId}
            </Typography>
            <Typography variant="body2">
              While this wallet is open, chat checks for replies even when this
              panel is closed. Pause anytime to stop checking.
            </Typography>
            <Typography variant="body2">
              Your conversation is stored on the support server. This extension
              stores your draft locally. Logs and health reports are shared only
              when you choose to send them. The developer can read your messages
              and attachments. Ask in chat to delete your history. The server
              and Cloudflare see your IP address. Never share keys, backups or a
              recovery phrase.
            </Typography>
            {denied && (
              <Alert severity="info">
                Allow personal communications and personally identifying
                information in Firefox to connect.
              </Alert>
            )}
            <Button variant="contained" onClick={() => void connect(true)}>
              Connect to support
            </Button>
          </Stack>
        )}
        {enabled && (
          <>
            <DialogContent
              dividers
              ref={list}
              role="log"
              aria-label="Conversation"
              onScroll={(event) => {
                const node = event.currentTarget;
                follow.current =
                  node.scrollHeight - node.clientHeight - node.scrollTop < 40;
                if (open && follow.current && latest > read) markRead(latest);
              }}
              sx={{ p: 2, minHeight: 80, bgcolor: "background.default" }}
            >
              {messages.length === 0 && (
                <Box sx={{ py: 4, px: 1 }}>
                  <Typography variant="h6">How can we help?</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Describe what happened and what you expected. You can close
                    this window and come back for a reply.
                  </Typography>
                </Box>
              )}
              {messages.map((m) => {
                const mine = m.role === "user";
                return (
                  <Box
                    key={m.id}
                    sx={{
                      mb: 1.5,
                      width: "fit-content",
                      maxWidth: "92%",
                      ml: mine ? "auto" : 0,
                    }}
                  >
                    <Typography
                      component="div"
                      variant="caption"
                      color="text.secondary"
                      textAlign={mine ? "right" : "left"}
                    >
                      {mine ? "You" : "Developer"} ·{" "}
                      {new Date(m.created * 1000).toLocaleString(undefined, {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </Typography>
                    <Box
                      sx={{
                        px: 1.5,
                        py: 1,
                        borderRadius: 2,
                        bgcolor: mine ? "action.selected" : "background.paper",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {m.kind === "report" ? (
                        <details>
                          <summary>Health report</summary>
                          <Box
                            component="pre"
                            sx={{ whiteSpace: "pre-wrap", fontSize: 12 }}
                          >
                            {m.body}
                          </Box>
                        </details>
                      ) : (
                        <Typography
                          variant="body2"
                          sx={{ whiteSpace: "pre-wrap" }}
                        >
                          {m.kind === "log" && m.size !== null
                            ? `Diagnostic log · ${sizeLabel(m.size)}`
                            : m.body}
                        </Typography>
                      )}
                      {m.kind === "request" && !mine && !replies.has(m.id) && (
                        <Stack direction="row" spacing={1} mt={1}>
                          <Button
                            variant="outlined"
                            size="small"
                            disabled={sending}
                            onClick={() => setReview({ request: m })}
                          >
                            Review health report
                          </Button>
                          <Button
                            size="small"
                            disabled={sending}
                            onClick={() => void submit(m)}
                          >
                            Decline
                          </Button>
                        </Stack>
                      )}
                    </Box>
                  </Box>
                );
              })}
            </DialogContent>
            <Stack spacing={1} sx={{ p: 1.5 }}>
              {failed && (
                <Alert severity="error" onClose={() => setFailed(false)}>
                  Could not confirm delivery. Check the conversation before
                  retrying.
                </Alert>
              )}
              <Stack direction="row" alignItems="center" flexWrap="wrap">
                <LogAttachment peerId={peerId} onSent={refresh} />
                <Button
                  size="small"
                  startIcon={<HealthAndSafetyOutlined />}
                  onClick={() => setReview({})}
                >
                  Health report
                </Button>
              </Stack>
              <Stack direction="row" spacing={1} alignItems="center">
                <TextField
                  fullWidth
                  multiline
                  maxRows={4}
                  size="small"
                  placeholder="Write a message…"
                  value={draft}
                  disabled={sending}
                  onChange={(event) => edit(event.target.value)}
                  slotProps={{
                    htmlInput: { maxLength: 16000, "aria-label": "Message" },
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                />
                <IconButton
                  color="primary"
                  aria-label="Send message"
                  disabled={sending || !draft.trim()}
                  onClick={() => void submit()}
                >
                  <Send />
                </IconButton>
              </Stack>
              <Typography variant="caption" color="text.secondary">
                Never share a recovery phrase, private key or password.
              </Typography>
            </Stack>
          </>
        )}
      </Dialog>
      {review && (
        <HealthReview
          peerId={peerId}
          request={review.request}
          onSent={() => sent(review.request)}
          onClose={() => setReview(undefined)}
        />
      )}
    </>
  );
}

function useConversation(peerId: string, enabled: boolean, open: boolean) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [status, setStatus] = useState("Connecting…");
  const [revision, setRevision] = useState(0);
  const cursor = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        while (active) {
          const page = await history(peerId, cursor.current, controller.signal);
          if (!active) return;
          if (page.length) {
            cursor.current = page[page.length - 1].id;
            setMessages((previous) => previous.concat(page));
          }
          if (page.length < 50) break;
        }
        if (active) setStatus("Connected");
      } catch {
        if (active) setStatus("Connection lost · Retrying…");
      }
      if (active) timer = window.setTimeout(poll, open ? 5000 : 60000);
    }
    void poll();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [peerId, enabled, open, revision]);

  return { messages, status, refresh: () => setRevision((n) => n + 1) };
}

function sizeLabel(bytes: number) {
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

function LogAttachment({
  peerId,
  onSent,
}: {
  peerId: string;
  onSent: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(0);
  const [controller, setController] = useState<AbortController>();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => controller?.abort(), [controller]);

  function select(next: File) {
    if (!next.size || next.size > 4 * 1024 ** 3) {
      setError("Choose a nonempty log file up to 4 GiB.");
      return;
    }
    setFile(next);
    setError("");
  }

  async function archive() {
    setLoading(true);
    try {
      const lines = await localLogArchive().readAll();
      if (!lines.length) {
        setError("The diagnostic log is empty.");
        return;
      }
      select(
        new File([lines.join("\n")], "Diagnostic log", { type: "text/plain" }),
      );
    } catch {
      setError("Could not read the diagnostic log.");
    } finally {
      setLoading(false);
    }
  }

  function close() {
    if (controller) {
      controller.abort();
      return;
    }
    setOpen(false);
    setFile(undefined);
    setError("");
  }

  async function submit() {
    if (!file || controller) return;
    const task = new AbortController();
    setController(task);
    setSent(0);
    setError("");
    try {
      await upload(peerId, file, setSent, task.signal);
      setFile(undefined);
      setOpen(false);
      onSent();
    } catch {
      setError(
        task.signal.aborted
          ? "Upload canceled. A retry starts from the beginning."
          : "Upload could not be confirmed. Check the chat before retrying.",
      );
    } finally {
      setController(undefined);
    }
  }

  return (
    <>
      <Button
        size="small"
        startIcon={<AttachFile />}
        onClick={() => setOpen(true)}
      >
        Attach log
      </Button>
      <Dialog
        open={open}
        onClose={controller || loading ? undefined : close}
        maxWidth="xs"
        fullWidth
        aria-labelledby="attach-title"
      >
        <DialogTitle id="attach-title">Attach a log</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <Alert severity="warning">
              The developer receives the entire file without redaction. Logs can
              reveal wallet addresses, amounts, transaction IDs and network
              details. Review the contents before sending. The filename stays
              private. Uploaded files expire after 30 days. Unfinished uploads
              expire after one day.
            </Alert>
            {!file ? (
              <>
                <Button
                  variant="outlined"
                  disabled={loading}
                  onClick={() => void archive()}
                >
                  Use local diagnostic log
                </Button>
                <Button
                  variant="outlined"
                  disabled={loading}
                  onClick={() => input.current?.click()}
                >
                  Choose a log file · Up to 4 GiB
                </Button>
                <input
                  hidden
                  ref={input}
                  type="file"
                  onChange={(event) => {
                    const picked = event.target.files?.[0];
                    if (picked) select(picked);
                    event.target.value = "";
                  }}
                />
              </>
            ) : (
              <>
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                  {file.name} · {sizeLabel(file.size)}
                </Typography>
                {!controller && <LogPreview file={file} />}
                {controller && (
                  <Box role="status">
                    <LinearProgress
                      aria-label="Upload progress"
                      variant="determinate"
                      value={(100 * sent) / file.size}
                    />
                    <Typography variant="caption">
                      {sent === file.size
                        ? "Finishing upload…"
                        : `${sizeLabel(sent)} of ${sizeLabel(file.size)}`}
                    </Typography>
                  </Box>
                )}
              </>
            )}
            {error && <Alert severity="error">{error}</Alert>}
            <Stack direction="row" justifyContent="flex-end" spacing={1}>
              <Button disabled={loading} onClick={close}>
                {controller ? "Cancel upload" : "Cancel"}
              </Button>
              {file && !controller && (
                <Button variant="contained" onClick={() => void submit()}>
                  {error ? "Retry upload" : "Send unredacted log"}
                </Button>
              )}
            </Stack>
          </Stack>
        </DialogContent>
      </Dialog>
    </>
  );
}
