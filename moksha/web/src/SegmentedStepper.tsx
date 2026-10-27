import { Box, Typography } from "@mui/material";
import { Check } from "@mui/icons-material";
import type { SvgIconComponent } from "@mui/icons-material";

export type WizardStep = { label: string; Icon: SvgIconComponent };

export default function SegmentedStepper({ steps, step }: { steps: WizardStep[]; step: number }) {
  return (
    <Box
      aria-label={`Step ${step + 1} of ${steps.length}: ${steps[step].label}`}
      sx={{ display: "grid", gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`, columnGap: 0.75, height: 38 }}
    >
      {steps.map(({ label, Icon }, index) => {
        const reached = index <= step;
        const StepIcon = index < step ? Check : Icon;
        return (
          <Box key={index} sx={{ display: "grid", gridTemplateRows: "20px 4px", rowGap: 1.25, minWidth: 0 }}>
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.75,
                minWidth: 0,
                color: index === step ? "text.primary" : "text.secondary",
              }}
            >
              <StepIcon sx={{ fontSize: 18, flexShrink: 0, color: reached ? "primary.main" : undefined }} />
              <Typography variant="body2" noWrap sx={{ fontSize: 13, lineHeight: "20px" }}>{label}</Typography>
            </Box>
            <Box sx={{ borderRadius: 0.5, bgcolor: reached ? "primary.main" : "divider" }} />
          </Box>
        );
      })}
    </Box>
  );
}
