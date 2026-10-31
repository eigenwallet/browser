import { Box, SxProps, Tooltip, Typography } from "@mui/material";
import { useAppSelector, useSettings } from "#store/hooks.ts";
import {
  getExchangeRate,
  getMarkup,
  piconerosToXmr,
  satsToBtc,
} from "#utils/conversionUtils.ts";

type Amount = number | null | undefined;

export function formatAmount(amount: number, precision: number): string {
  const fixed = amount.toFixed(precision);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

export function AmountWithUnit({
  amount,
  unit,
  fixedPrecision,
  exchangeRate,
  parenthesisText,
  labelStyles,
  amountStyles,
  disableTooltip = false,
}: {
  amount: Amount;
  unit: string;
  fixedPrecision: number;
  exchangeRate?: Amount;
  parenthesisText?: string | null;
  labelStyles?: SxProps;
  amountStyles?: SxProps;
  disableTooltip?: boolean;
}) {
  const [fetchFiatPrices, fiatCurrency] = useSettings((settings) => [
    settings.fetchFiatPrices,
    settings.fiatCurrency,
  ]);
  const title =
    fetchFiatPrices &&
    exchangeRate != null &&
    amount != null &&
    fiatCurrency != null
      ? `≈ ${(exchangeRate * amount).toFixed(2)} ${fiatCurrency}`
      : "";

  const content = (
    <span>
      <Box sx={{ display: "inline", ...amountStyles }}>
        {amount != null ? formatAmount(amount, fixedPrecision) : "?"}
      </Box>{" "}
      <Box sx={{ display: "inline", ...labelStyles }}>
        {unit}
        {parenthesisText != null ? ` (${parenthesisText})` : null}
      </Box>
    </span>
  );

  if (disableTooltip) {
    return content;
  }

  return (
    <Tooltip arrow title={title}>
      {content}
    </Tooltip>
  );
}

export function FiatPiconeroAmount({
  amount,
  fixedPrecision = 2,
}: {
  amount: Amount;
  fixedPrecision?: number;
}) {
  const xmrPrice = useAppSelector((state) => state.rates.xmrPrice);
  const [fetchFiatPrices, fiatCurrency] = useSettings((settings) => [
    settings.fetchFiatPrices,
    settings.fiatCurrency,
  ]);

  if (
    !fetchFiatPrices ||
    fiatCurrency == null ||
    amount == null ||
    xmrPrice == null
  ) {
    return null;
  }

  return (
    <span>
      {(piconerosToXmr(amount) * xmrPrice).toFixed(fixedPrecision)}{" "}
      {fiatCurrency}
    </span>
  );
}

AmountWithUnit.defaultProps = {
  exchangeRate: null,
};

export function BitcoinAmount({
  amount,
  fixedPrecision = 8,
}: {
  amount: Amount;
  fixedPrecision?: number;
}) {
  const btcRate = useAppSelector((state) => state.rates.btcPrice);

  return (
    <AmountWithUnit
      amount={amount}
      unit="BTC"
      fixedPrecision={fixedPrecision}
      exchangeRate={btcRate}
    />
  );
}

export function MoneroAmount({
  amount,
  fixedPrecision = 4,
  labelStyles,
  amountStyles,
  disableTooltip = false,
}: {
  amount: Amount;
  fixedPrecision?: number;
  labelStyles?: SxProps;
  amountStyles?: SxProps;
  disableTooltip?: boolean;
}) {
  const xmrRate = useAppSelector((state) => state.rates.xmrPrice);

  return (
    <AmountWithUnit
      amount={amount}
      unit="XMR"
      fixedPrecision={fixedPrecision}
      exchangeRate={xmrRate}
      labelStyles={labelStyles}
      amountStyles={amountStyles}
      disableTooltip={disableTooltip}
    />
  );
}

export function MoneroBitcoinExchangeRate({
  rate,
  displayMarkup = false,
}: {
  rate: Amount;
  displayMarkup?: boolean;
}) {
  const marketRate = useAppSelector((state) => state.rates?.xmrBtcRate);
  const markup =
    displayMarkup && marketRate != null && rate != null
      ? `${getMarkup(rate, marketRate).toFixed(2)}% markup`
      : null;

  return (
    <AmountWithUnit
      amount={rate}
      unit="XMR/BTC"
      fixedPrecision={8}
      parenthesisText={markup}
    />
  );
}

export function MoneroBitcoinExchangeRateFromAmounts({
  satsAmount,
  piconeroAmount,
  displayMarkup = false,
}: {
  satsAmount: number;
  piconeroAmount: number;
  displayMarkup?: boolean;
}) {
  const rate = getExchangeRate(satsAmount, piconeroAmount);

  return (
    <MoneroBitcoinExchangeRate rate={rate} displayMarkup={displayMarkup} />
  );
}

export function MoneroSatsExchangeRate({
  rate,
  displayMarkup = false,
}: {
  rate: Amount;
  displayMarkup?: boolean;
}) {
  const btc = rate == null ? null : satsToBtc(rate);

  return <MoneroBitcoinExchangeRate rate={btc} displayMarkup={displayMarkup} />;
}

export function MoneroSatsMarkup({ rate }: { rate: Amount }) {
  const marketRate = useAppSelector((state) => state.rates?.xmrBtcRate);
  const btcRate = rate == null ? null : satsToBtc(rate);

  if (marketRate == null || btcRate == null) {
    return <span>?</span>;
  }

  const markup = getMarkup(btcRate, marketRate);

  return <span>{markup.toFixed(2)}%</span>;
}

export function SatsAmount({
  amount,
  fixedPrecision,
}: {
  amount: Amount;
  fixedPrecision?: number;
}) {
  const btcAmount = amount == null ? null : satsToBtc(amount);
  return <BitcoinAmount amount={btcAmount} fixedPrecision={fixedPrecision} />;
}

export function PiconeroAmount({
  amount,
  fixedPrecision = 8,
  labelStyles,
  amountStyles,
  disableTooltip = false,
}: {
  amount: Amount;
  fixedPrecision?: number;
  labelStyles?: SxProps;
  amountStyles?: SxProps;
  disableTooltip?: boolean;
}) {
  return (
    <MoneroAmount
      amount={amount == null ? null : piconerosToXmr(amount)}
      fixedPrecision={fixedPrecision}
      labelStyles={labelStyles}
      amountStyles={amountStyles}
      disableTooltip={disableTooltip}
    />
  );
}
