import * as THREE from "three";

export type PersonaType = "FOCUSED" | "CASUAL" | "ELDERLY" | "FAMILY";

export interface Persona {
  type: PersonaType;
  color: string;
  speed: number;
  patienceDecay: number;
  impulseWeight: number;
}

export type MacroState =
  | "SEARCH_ITEM" // walking toward the next item on the shopping list
  | "BROWSE_FIXTURE" // stopped, dwelling at a shelf/promo to "pick" an item
  | "IMPULSE_DIVERT" // spontaneously walking toward an eye-catching promo
  | "CHECKOUT" // heading to / waiting at the checkout counter
  | "ABANDON"; // given up and abandoned cart

/**
 * What one agent publishes to the shared spatial tracker. The power-law
 * avoidance model needs relative *velocity* as well as relative position —
 * time-to-collision is undefined without it — so neighbours are exchanged as
 * full kinematic state rather than bare positions.
 *
 * These are live references to each agent's own vectors, not copies, so the
 * tracker stays allocation-free and always reads current-frame values.
 */
export interface AgentKinematics {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  /** Physical body radius, used for hard contact resolution. */
  radius: number;
}

export interface AgentData {
  id: string;
  persona: Persona;
  position: THREE.Vector3;
  targetPosition: THREE.Vector3;
  rotation: number; // Y-axis angle
  patience: number; // 0.0 to 1.0
  macroState: MacroState;
  currentUtilityScore: number;
}

export interface StoreFixture {
  id: string;
  position: [number, number, number];
  args: [number, number, number]; // width, height, depth
  type: "SHELF" | "PROMO" | "CHECKOUT" | "EXIT";
  color: string;
}
