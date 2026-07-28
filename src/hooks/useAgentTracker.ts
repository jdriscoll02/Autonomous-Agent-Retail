import { useContext } from "react";
import { AgentTrackerContext } from "../context/AgentTrackerContext";

export const useAgentTracker = () => {
  const context = useContext(AgentTrackerContext);
  if (!context) {
    throw new Error(
      "useAgentTracker must be used within an AgentTrackerProvider",
    );
  }
  return context;
};
