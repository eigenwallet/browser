import { store } from "@/state/store";
import { selectWallet } from "@/state/walletSlice";

export { supportAuthorization } from "./engine";

export async function supportPeerId(): Promise<string> {
  const wallet = selectWallet(store.getState());
  if (!wallet) throw new Error("No wallet is open");
  return wallet.peer_id;
}
