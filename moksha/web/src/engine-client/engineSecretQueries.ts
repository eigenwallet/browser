import type { Command, WalletBackupExport } from "gui-shared/models";

interface SecretAnswers {
  SeedPhrase: string;
  SupportAuthorization: string;
  WalletBackup: WalletBackupExport;
}
type SecretKind = keyof SecretAnswers;

const MISSING: Record<SecretKind, string> = {
  SeedPhrase:
    "The engine completed the seed query without returning a seed phrase",
  SupportAuthorization:
    "The engine completed the support query without returning an authorization",
  WalletBackup: "The engine completed the backup without returning an archive",
};

interface PendingSecret {
  kind: SecretKind;
  answer: SecretAnswers[SecretKind] | null;
}

const waiting = new Map<string, PendingSecret>();

export async function secretQuery<K extends SecretKind>(
  kind: K,
  command: (queryId: string) => Command,
  send: (command: Command) => Promise<void>,
): Promise<SecretAnswers[K]> {
  const queryId = crypto.randomUUID();
  const pending: PendingSecret = { kind, answer: null };
  waiting.set(queryId, pending);
  try {
    await send(command(queryId));
    if (pending.answer === null) throw new Error(MISSING[kind]);
    return pending.answer as SecretAnswers[K];
  } finally {
    waiting.delete(queryId);
  }
}

export function secretAnswerReceived<K extends SecretKind>(
  kind: K,
  queryId: string,
  answer: SecretAnswers[K],
): boolean {
  const pending = waiting.get(queryId);
  if (pending?.kind !== kind) return false;
  pending.answer = answer;
  return true;
}

export function clearSecretQueries(): void {
  waiting.clear();
}
