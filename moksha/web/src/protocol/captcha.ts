export type CaptchaStatus = {
  requestId: string;
  siteKey: string;
  submitted: boolean;
  error: string | null;
};

export type WebsiteCaptchaRequest = CaptchaStatus & { nonce: string };
export type WebsiteCaptchaResult = {
  nonce: string;
  kind: "token" | "cancel";
  token?: string;
};

export type CaptchaStatuses = Readonly<Record<string, CaptchaStatus>>;
