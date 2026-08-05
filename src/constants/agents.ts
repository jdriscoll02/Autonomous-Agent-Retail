export interface Persona {
  type: string;
  color: string;
  /**
   * Preferred walking pace in metres per second.
   *
   * These were previously "units per frame at 60fps" and got multiplied by
   * FRAME_RATE_BASELINE at the call site, which put FOCUSED shoppers at
   * 4.2 m/s — a jog. That didn't matter under a distance-based avoidance
   * model, but the power-law model reasons in *seconds to collision* against
   * a ~3s horizon, so the numbers have to be real walking speeds or the whole
   * time horizon is meaningless. Observed in-store pedestrian speeds sit
   * between roughly 0.8 m/s and 1.5 m/s.
   */
  speed: number;
  patienceDecay: number;
  impulseWeight: number;
  /**
   * 0..1. How well this persona knows *this specific store's* layout —
   * seeds the initial uncertainty in an agent's belief about where an
   * unvisited shopping-list item actually is (see `src/lib/cognitiveMap.ts`).
   * 1 = beelines straight to the right aisle; 0 = the first guess could send
   * them toward the wrong one entirely, self-correcting once they're close
   * enough to read the signage.
   */
  storeFamiliarity: number;
}

export const PERSONAS: Record<string, Persona> = {
  FOCUSED: {
    type: "FOCUSED",
    color: "#ef4444",
    speed: 1.45,
    patienceDecay: 0.0006,
    impulseWeight: 0.1,
    storeFamiliarity: 0.85, // in and out — a regular who knows exactly where things are
  },
  CASUAL: {
    type: "CASUAL",
    color: "#10b981",
    speed: 1.15,
    patienceDecay: 0.0002,
    impulseWeight: 0.7,
    storeFamiliarity: 0.55, // shops here sometimes, roughly recalls the layout
  },
  ELDERLY: {
    type: "ELDERLY",
    color: "#3b82f6",
    speed: 0.85,
    patienceDecay: 0.0001,
    impulseWeight: 0.2,
    storeFamiliarity: 0.75, // creature of habit, longtime regular
  },
  BARGAIN_HUNTER: {
    type: "BARGAIN_HUNTER",
    color: "#f59e0b",
    speed: 1.25,
    patienceDecay: 0.0003,
    impulseWeight: 0.9,
    storeFamiliarity: 0.35, // chases deals across different stores, less fixed on this one's layout
  },
};
