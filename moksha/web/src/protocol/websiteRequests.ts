export type WebsiteStartStep =
  | "details"
  | "checking"
  | "deposit"
  | "starting";

export type WebsiteStartRequest = {
  id: string;
  origin: string;
  privateWindow: boolean;
  maker: { label: string; peerId: string };
  enteredSats: number;
  step: WebsiteStartStep;
};
