import { createContext } from "react";
import type { AgentKinematics } from "../types/types";

export type AgentMap = Map<string, AgentKinematics>;

export const AgentTrackerContext =
  createContext<React.RefObject<AgentMap> | null>(null);
