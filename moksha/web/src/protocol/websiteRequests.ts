import type { Command } from "gui-shared/models";

export type WebsiteControlRequest = {
  id: string;
  origin: string;
  command: Extract<Command, { cmd: "cancel_swap" | "resume_swap" }>;
};

export type WebsiteStartStep =
  | "details"
  | "checking"
  | "deposit"
  | "starting";

export type WebsiteStartRequest = {
  id: string;
  origin: string;
  lockSats: number;
  step: WebsiteStartStep;
};
