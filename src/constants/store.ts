import * as THREE from "three";

interface NavNode {
  id: string;
  position: THREE.Vector3;
  neighbors: string[]; // ids of directly reachable nodes (no shelf between them)
}

/* ============================================================================
 * NAVIGATION GRAPH
 * A simple 4x2 grid: one row south of the aisles, one row north of them, with
 * columns running through the open gaps between aisles. Every edge in this
 * graph is guaranteed clear of shelf geometry by construction, which is what
 * actually stops agents from walking through the aisles.
 * ==========================================================================*/
export const NAV_NODES: NavNode[] = [
  // ==========================================
  // --- NORTHERNMOST REGION (Z = -20) ---
  // ==========================================
  {
    id: "NW_FAR",
    position: new THREE.Vector3(-10, 0.75, -20),
    neighbors: ["NW"],
  },
  {
    id: "N_MID_LEFT_FAR",
    position: new THREE.Vector3(-2.5, 0.75, -20),
    neighbors: ["N_MID_LEFT"],
  },

  // ==========================================
  // --- NORTH CONCOURSE / AISLE HEADS (Z = -7) ---
  // ==========================================
  {
    id: "NW",
    position: new THREE.Vector3(-10, 0.75, -7),
    neighbors: ["NW_FAR", "W_AISLE_N", "N_MID_LEFT"],
  },
  {
    id: "N_MID_LEFT",
    position: new THREE.Vector3(-2.5, 0.75, -7),
    neighbors: ["N_MID_LEFT_FAR", "NW", "ML_AISLE_N", "N_MID_RIGHT"],
  },
  {
    id: "N_MID_RIGHT",
    position: new THREE.Vector3(2.5, 0.75, -7),
    neighbors: ["N_MID_LEFT", "MR_AISLE_N", "NE"],
  },
  {
    id: "NE",
    position: new THREE.Vector3(8, 0.75, -7),
    neighbors: ["N_MID_RIGHT", "E_AISLE_N"],
  },

  // ==========================================
  // --- NORTH-MID INTERMEDIATE POINTS (Z = -13.5) ---
  // ==========================================
  {
    id: "W_AISLE_N",
    position: new THREE.Vector3(-10, 0.75, -13.5),
    neighbors: ["NW", "W_MID_CROSS"],
  },
  {
    id: "ML_AISLE_N",
    position: new THREE.Vector3(-2.5, 0.75, -13.5),
    neighbors: ["N_MID_LEFT", "ML_MID_CROSS"],
  },
  {
    id: "MR_AISLE_N",
    position: new THREE.Vector3(2.5, 0.75, -13.5),
    neighbors: ["N_MID_RIGHT", "MR_MID_CROSS"],
  },
  {
    id: "E_AISLE_N",
    position: new THREE.Vector3(8, 0.75, -13.5),
    neighbors: ["NE", "E_MID_CROSS"],
  },

  // ==========================================
  // --- MID-STORE CROSS-AISLE (Z = 0) ---
  // ==========================================
  {
    id: "W_MID_CROSS",
    position: new THREE.Vector3(-10, 0.75, -2),
    neighbors: ["W_AISLE_N", "W_AISLE_S", "ML_MID_CROSS"],
  },
  {
    id: "ML_MID_CROSS",
    position: new THREE.Vector3(-2.5, 0.75, -2),
    neighbors: ["ML_AISLE_N", "ML_AISLE_S", "W_MID_CROSS", "MR_MID_CROSS"],
  },
  {
    id: "MR_MID_CROSS",
    position: new THREE.Vector3(2.5, 0.75, -2),
    neighbors: ["MR_AISLE_N", "MR_AISLE_S", "ML_MID_CROSS", "E_MID_CROSS"],
  },
  {
    id: "E_MID_CROSS",
    position: new THREE.Vector3(8, 0.75, -2),
    neighbors: ["E_AISLE_N", "E_AISLE_S", "MR_MID_CROSS"],
  },

  // ==========================================
  // --- SOUTH-MID INTERMEDIATE POINTS (Z = 3) ---
  // ==========================================
  {
    id: "W_AISLE_S",
    position: new THREE.Vector3(-10, 0.75, 3),
    neighbors: ["W_MID_CROSS", "SW"],
  },
  {
    id: "ML_AISLE_S",
    position: new THREE.Vector3(-2.5, 0.75, 3),
    neighbors: ["ML_MID_CROSS", "S_MID_LEFT"],
  },
  {
    id: "MR_AISLE_S",
    position: new THREE.Vector3(2.5, 0.75, 3),
    neighbors: ["MR_MID_CROSS", "S_MID_RIGHT"],
  },
  {
    id: "E_AISLE_S",
    position: new THREE.Vector3(8, 0.75, 3),
    neighbors: ["E_MID_CROSS", "SE"],
  },

  // ==========================================
  // --- MAIN CENTRAL CONCOURSE (Z = 6) ---
  // ==========================================
  {
    id: "SW",
    position: new THREE.Vector3(-10, 0.75, 6),
    neighbors: ["W_AISLE_S", "S_MID_LEFT", "SW_MID"],
  },
  {
    id: "S_MID_LEFT",
    position: new THREE.Vector3(-2.5, 0.75, 6),
    neighbors: ["SW", "ML_AISLE_S", "S_MID_RIGHT", "S_MID_LEFT_SOUTH"],
  },
  {
    id: "S_MID_RIGHT",
    position: new THREE.Vector3(2.5, 0.75, 6),
    neighbors: ["S_MID_LEFT", "MR_AISLE_S", "SE", "S_MID_RIGHT_SOUTH"],
  },
  {
    id: "SE",
    position: new THREE.Vector3(8, 0.75, 6),
    neighbors: ["S_MID_RIGHT", "E_AISLE_S", "SE_MID"],
  },

  // ==========================================
  // --- NEW SOUTH INTERMEDIATE ROW (Z = 10.5) ---
  // ==========================================
  {
    id: "SW_MID",
    position: new THREE.Vector3(-10, 0.75, 10.5),
    neighbors: ["SW", "S_SOUTH_WEST"],
  },
  {
    id: "S_MID_LEFT_SOUTH",
    position: new THREE.Vector3(-2.5, 0.75, 10.5),
    neighbors: ["S_MID_LEFT", "S_SOUTH_MID_LEFT"],
  },
  {
    id: "S_MID_RIGHT_SOUTH",
    position: new THREE.Vector3(2.5, 0.75, 10.5),
    neighbors: ["S_MID_RIGHT", "S_SOUTH_MID_RIGHT"],
  },
  {
    id: "SE_MID",
    position: new THREE.Vector3(8, 0.75, 10.5),
    neighbors: ["SE", "S_SOUTH_EAST"],
  },

  // ==========================================
  // --- NEW SOUTH CONCOURSE (Z = 15) ---
  // ==========================================
  {
    id: "S_SOUTH_WEST",
    position: new THREE.Vector3(-10, 0.75, 15),
    neighbors: ["SW_MID", "S_SOUTH_MID_LEFT"],
  },
  {
    id: "S_SOUTH_MID_LEFT",
    position: new THREE.Vector3(-2.5, 0.75, 15),
    neighbors: ["S_SOUTH_WEST", "S_MID_LEFT_SOUTH", "S_SOUTH_MID_RIGHT"],
  },
  {
    id: "S_SOUTH_MID_RIGHT",
    position: new THREE.Vector3(2.5, 0.75, 15),
    neighbors: ["S_SOUTH_MID_LEFT", "S_MID_RIGHT_SOUTH", "S_SOUTH_EAST"],
  },
  {
    id: "S_SOUTH_EAST",
    position: new THREE.Vector3(8, 0.75, 15),
    neighbors: ["S_SOUTH_MID_RIGHT", "SE_MID", "SE_FAR"],
  },

  // ==========================================
  // --- NEW SOUTHERNMOST REGION (Z = 20) ---
  // ==========================================
  {
    id: "SW_FAR",
    position: new THREE.Vector3(-10, 0.75, 20),
    neighbors: ["S_SOUTH_WEST"],
  },
  {
    id: "S_SOUTH_MID_LEFT_FAR",
    position: new THREE.Vector3(-2.5, 0.75, 20),
    neighbors: ["S_SOUTH_MID_LEFT"],
  },
  {
    id: "SE_FAR",
    position: new THREE.Vector3(8, 0.75, 20),
    neighbors: ["S_SOUTH_EAST"],
  },
];

export const NAV_NODE_MAP = new Map(NAV_NODES.map((n) => [n.id, n]));

export interface FixtureData {
  id: string;
  position: THREE.Vector3;
  size: THREE.Vector3;
  type: "SHELF" | "PROMO" | "CHECKOUT";
  color: string;
  attractiveness: number; // 0..1, visual pull used by the impulse utility score
  /**
   * Where an agent actually stands to interact with this fixture. Deliberately
   * offset from `position` so agents stop beside/in front of the mesh instead
   * of walking into it.
   */
  approachPoint: THREE.Vector3;
}

/* ============================================================================
 * STORE FIXTURES
 * Aisles run north-south. `approachPoint` for each aisle sits just inside the
 * open gap beside it (never inside the shelf volume), so pathing there can
 * never require crossing shelf geometry.
 * ==========================================================================*/
export const FixtureIds = {
  AISLE1: "aisle-1",
  AISLE2: "aisle-2",
  AISLE3: "aisle-3",
  AISLE4: "aisle-4",
  AISLE5: "aisle-5",
  AISLE6: "aisle-6",
  PROMOGRUEN1: "promo-gruen-1",
  PROMOGRUEN2: "promo-gruen-2",
  CHECKOUT: "checkout",
  EXIT: "exit",
};

export const STORE_FIXTURES: FixtureData[] = [
  // ==========================================
  // --- NORTHERN SHELF BLOCK (Z = -10.25) ---
  // ==========================================
  {
    id: FixtureIds.AISLE4,
    position: new THREE.Vector3(-5.25, 1.5, -10.25),
    size: new THREE.Vector3(1.5, 3, 5.5),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-2.5, 0.75, -10.25), // Accessible from ML_AISLE_N
  },
  {
    id: FixtureIds.AISLE5,
    position: new THREE.Vector3(0, 1.5, -10.25),
    size: new THREE.Vector3(1.5, 3, 5.5),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-2.5, 0.75, -10.25), // Accessible from ML_AISLE_N
  },
  {
    id: FixtureIds.AISLE6,
    position: new THREE.Vector3(5.25, 1.5, -10.25),
    size: new THREE.Vector3(1.5, 3, 5.5),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(2.5, 0.75, -10.25), // Accessible from MR_AISLE_N
  },

  // ==========================================
  // --- SOUTHERN SHELF BLOCK (Z = 3.0) ---
  // ==========================================
  {
    id: FixtureIds.AISLE1,
    position: new THREE.Vector3(-5.25, 1.5, 3),
    size: new THREE.Vector3(1.5, 3, 4.5),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-2.5, 0.75, 3), // Accessible from ML_AISLE_S
  },
  {
    id: FixtureIds.AISLE2,
    position: new THREE.Vector3(0, 1.5, 3),
    size: new THREE.Vector3(1.5, 3, 4.5),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-2.5, 0.75, 3), // Accessible from ML_AISLE_S
  },
  {
    id: FixtureIds.AISLE3,
    position: new THREE.Vector3(5.25, 1.5, 3),
    size: new THREE.Vector3(1.5, 3, 4.5),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(2.5, 0.75, 3), // Accessible from MR_AISLE_S
  },

  // ==========================================
  // --- PROMOTIONAL DISPLAYS ---
  // ==========================================
  {
    id: FixtureIds.PROMOGRUEN1,
    position: new THREE.Vector3(8, 0.75, -13.5),
    size: new THREE.Vector3(2, 1.5, 2),
    type: "PROMO",
    color: "#ec4899",
    attractiveness: 0.45,
    approachPoint: new THREE.Vector3(8, 0.75, -11.5), // Accessible from E_AISLE_N
  },
  {
    id: FixtureIds.PROMOGRUEN2,
    position: new THREE.Vector3(-12.5, 0.75, 10.5),
    size: new THREE.Vector3(2, 1.5, 2),
    type: "PROMO",
    color: "#ec4899",
    attractiveness: 0.95,
    approachPoint: new THREE.Vector3(-2.5, 0.75, 12.5), // Accessible from S_MID_LEFT_SOUTH
  },

  // ==========================================
  // --- CHECKOUT & EXIT (SOUTH ZONE Z = 15 -> 20) ---
  // ==========================================
  {
    id: FixtureIds.CHECKOUT,
    position: new THREE.Vector3(2.5, 1, 15),
    size: new THREE.Vector3(3, 2, 1.5),
    type: "CHECKOUT",
    color: "#8b5cf6",
    attractiveness: 0.0,
    approachPoint: new THREE.Vector3(2.5, 0.75, 13.5), // North side facing S_SOUTH_MID_RIGHT
  },
  {
    id: FixtureIds.EXIT,
    position: new THREE.Vector3(8, 1, 20),
    size: new THREE.Vector3(2, 2, 1.5),
    type: "CHECKOUT",
    color: "rgba(250, 76, 76, 1)",
    attractiveness: 0.0,
    approachPoint: new THREE.Vector3(8, 0.75, 18.5), // North side facing SE_FAR
  },
];
