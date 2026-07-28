import { createContext } from "react";
import * as THREE from "three";

export type AgentMap = Map<string, THREE.Vector3>;

export const AgentTrackerContext =
  createContext<React.RefObject<AgentMap> | null>(null);
