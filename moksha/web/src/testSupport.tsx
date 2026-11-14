import type { ReactNode } from "react";

export const displayComponents = {
  SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
  PiconeroAmount: ({ amount }: { amount: number }) => (
    <span>{amount} piconero</span>
  ),
  BitcoinIcon: () => null,
  MoneroIcon: () => null,
  ClickToCopy: ({ children }: { children: ReactNode }) => <>{children}</>,
};
