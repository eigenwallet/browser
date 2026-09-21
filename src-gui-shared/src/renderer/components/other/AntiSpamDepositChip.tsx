import { Chip, Tooltip } from "@mui/material";
import { BidQuote } from "#models/tauriModel.ts";

const FULL_WARNING_ANTI_SPAM_DEPOSIT_RATIO = 0.1;

export default function AntiSpamDepositChip(quote: BidQuote) {
  const full_refund: boolean =
    quote.refund_policy.type === "FullRefund"
      ? true
      : quote.refund_policy.content.anti_spam_deposit_ratio === 0;
  const earnest_deposit_ratio =
    Math.round(
      (quote.refund_policy.type === "FullRefund"
        ? 0
        : quote.refund_policy.content?.anti_spam_deposit_ratio) * 1000,
    ) / 1000;
  const guaranteed_refund_percentage = (1 - earnest_deposit_ratio) * 100;
  const normalized_warning_intensity = Math.min(
    earnest_deposit_ratio / FULL_WARNING_ANTI_SPAM_DEPOSIT_RATIO,
    1,
  );
  const warning_intensity = Math.sqrt(normalized_warning_intensity);

  const tooltip_text = full_refund
    ? "100% refund cryptographically guaranteed."
    : `${guaranteed_refund_percentage}% refund cryptographically guaranteed. During refunds maker may withhold the remaining ${earnest_deposit_ratio * 100}% to deter spamming. Does not apply to successful swaps`;
  const text = `${guaranteed_refund_percentage}% refund guaranteed`;

  return (
    <Tooltip title={tooltip_text} arrow>
      <Chip
        label={text}
        size="small"
        variant="outlined"
        clickable
        component="a"
        href="https://docs.eigenwallet.org/advanced/anti_spam_deposit"
        target="_blank"
        rel="noopener noreferrer"
        sx={(theme) => {
          const successMain = (theme.vars || theme).palette.success.main;
          const warningMain = (theme.vars || theme).palette.warning.main;
          const chipColor = `color-mix(in srgb, ${successMain} ${(1 - warning_intensity) * 100}%, ${warningMain} ${warning_intensity * 100}%)`;

          return {
            backgroundColor: `color-mix(in srgb, ${chipColor} ${12 + warning_intensity * 14}%, ${theme.palette.background.paper})`,
            borderColor: `color-mix(in srgb, ${chipColor} ${35 + warning_intensity * 20}%, ${theme.palette.divider})`,
            color: chipColor,
          };
        }}
      />
    </Tooltip>
  );
}
