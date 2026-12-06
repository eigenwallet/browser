export interface EngineDeath {
  reason: string;
}

export type EngineLoad =
  | { phase: "downloading" }
  | { phase: "starting" }
  | { phase: "ready" };

export type EngineLifecycle =
  | EngineLoad
  | {
      phase: "dead";
      death: EngineDeath;
      wasReady: boolean;
    };
