import { VISUALLY_HIDDEN } from "./visuallyHidden";

export default function LiveStatus({ children }: { children: string | null }) {
  return (
    <span role="status" style={VISUALLY_HIDDEN}>
      {children}
    </span>
  );
}
