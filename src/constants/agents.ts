export interface Persona {
  type: string;
  color: string;
  speed: number;
  patienceDecay: number;
  impulseWeight: number;
}

export const PERSONAS: Record<string, Persona> = {
  FOCUSED: {
    type: "FOCUSED",
    color: "#ef4444",
    speed: 0.07,
    patienceDecay: 0.0006,
    impulseWeight: 0.1,
  },
  CASUAL: {
    type: "CASUAL",
    color: "#10b981",
    speed: 0.04,
    patienceDecay: 0.0002,
    impulseWeight: 0.7,
  },
  ELDERLY: {
    type: "ELDERLY",
    color: "#3b82f6",
    speed: 0.025,
    patienceDecay: 0.0001,
    impulseWeight: 0.2,
  },
  BARGAIN_HUNTER: {
    type: "BARGAIN_HUNTER",
    color: "#f59e0b",
    speed: 0.05,
    patienceDecay: 0.0003,
    impulseWeight: 0.9,
  },
};
