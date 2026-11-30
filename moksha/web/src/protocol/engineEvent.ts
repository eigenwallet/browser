import {
  createAction,
  type PayloadAction,
  type UnknownAction,
} from "@reduxjs/toolkit";
import type { EngineEvent } from "gui-shared/models";

export const engineEvent = createAction(
  "engine/event",
  (event: EngineEvent) => ({
    payload: event,
    meta: { receivedAtMs: Date.now() },
  }),
);

export const onEngine =
  <K extends EngineEvent["channelName"]>(name: K) =>
  (
    action: UnknownAction,
  ): action is PayloadAction<
    Extract<EngineEvent, { channelName: K }>,
    string,
    { receivedAtMs: number }
  > =>
    engineEvent.match(action) && action.payload.channelName === name;
