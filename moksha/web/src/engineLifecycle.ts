export interface EngineDeath {
  reason: string;
}

export type EngineLoad =
  | {
      phase: "downloading";
      loaded: number;
      total: number | null;
    }
  | { phase: "starting" }
  | { phase: "ready" };

export type EngineLifecycle =
  | EngineLoad
  | {
      phase: "dead";
      death: EngineDeath;
      wasReady: boolean;
    };

export function engineDeath(lifecycle: EngineLifecycle): EngineDeath | null {
  return lifecycle.phase === "dead" ? lifecycle.death : null;
}
