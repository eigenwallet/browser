import { createContext, ReactNode, useContext } from "react";

const FeedbackAvailable = createContext(true);

export function FeedbackAvailability({
  available,
  children,
}: {
  available: boolean;
  children: ReactNode;
}) {
  return (
    <FeedbackAvailable.Provider value={available}>
      {children}
    </FeedbackAvailable.Provider>
  );
}

export function useFeedbackAvailable(): boolean {
  return useContext(FeedbackAvailable);
}
