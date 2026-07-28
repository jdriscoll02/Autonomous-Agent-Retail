import { useRef } from "react";
import {
  AgentTrackerContext,
  type AgentMap,
} from "../context/AgentTrackerContext";

export const AgentTrackerProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const agentMapRef = useRef<AgentMap>(new Map());
  return (
    <AgentTrackerContext.Provider value={agentMapRef}>
      {children}
    </AgentTrackerContext.Provider>
  );
};
