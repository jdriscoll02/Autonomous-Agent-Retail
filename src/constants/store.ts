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
  {
    id: "SW",
    position: new THREE.Vector3(-8, 0.75, 6),
    neighbors: ["NW", "S1"],
  },
  {
    id: "NW",
    position: new THREE.Vector3(-8, 0.75, -7),
    neighbors: ["SW", "N1"],
  },
  {
    id: "S1",
    position: new THREE.Vector3(-2.5, 0.75, 6),
    neighbors: ["SW", "N1", "S2"],
  },
  {
    id: "N1",
    position: new THREE.Vector3(-2.5, 0.75, -7),
    neighbors: ["NW", "S1", "N2"],
  },
  {
    id: "S2",
    position: new THREE.Vector3(2.5, 0.75, 6),
    neighbors: ["S1", "N2", "SE"],
  },
  {
    id: "N2",
    position: new THREE.Vector3(2.5, 0.75, -7),
    neighbors: ["N1", "S2", "NE"],
  },
  {
    id: "SE",
    position: new THREE.Vector3(8, 0.75, 6),
    neighbors: ["S2", "NE"],
  },
  {
    id: "NE",
    position: new THREE.Vector3(8, 0.75, -7),
    neighbors: ["SE", "N2"],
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
export const STORE_FIXTURES: FixtureData[] = [
  {
    id: "aisle-1",
    position: new THREE.Vector3(-5, 1.5, -2),
    size: new THREE.Vector3(1.5, 3, 7),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-3.35, 0.75, -2), // east side, gap toward aisle-2
  },
  {
    id: "aisle-2",
    position: new THREE.Vector3(0, 1.5, -2),
    size: new THREE.Vector3(1.5, 3, 7),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-1.65, 0.75, -2), // west side, gap toward aisle-1
  },
  {
    id: "aisle-3",
    position: new THREE.Vector3(5, 1.5, -2),
    size: new THREE.Vector3(1.5, 3, 7),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(3.35, 0.75, -2), // west side, gap toward aisle-2
  },
  {
    id: "aisle-4",
    position: new THREE.Vector3(-5, 1.5, -13),
    size: new THREE.Vector3(1.5, 3, 7),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(-3.35, 0.75, -13), // east side, gap toward aisle-4
  },
  {
    id: "aisle-5",
    position: new THREE.Vector3(0, 1.5, -13),
    size: new THREE.Vector3(1.5, 3, 7),
    type: "SHELF",
    color: "#475569",
    attractiveness: 0.2,
    approachPoint: new THREE.Vector3(3.35, 0.75, -13), // west side, gap toward aisle-5
  },
  {
    id: "promo-gruen-1",
    position: new THREE.Vector3(8, 0.75, -13),
    size: new THREE.Vector3(2, 1.5, 2),
    type: "PROMO",
    color: "#ec4899",
    attractiveness: 0.45,
    approachPoint: new THREE.Vector3(8, 0.75, -11), // north side
  },
  {
    id: "promo-gruen-2",
    position: new THREE.Vector3(-1, 0.75, 4),
    size: new THREE.Vector3(2, 1.5, 2),
    type: "PROMO",
    color: "#ec4899",
    attractiveness: 0.95,
    approachPoint: new THREE.Vector3(-1, 0.75, 5.9), // south side, facing the display
  },
  {
    id: "checkout",
    position: new THREE.Vector3(6, 1, 6),
    size: new THREE.Vector3(3, 2, 1.5),
    type: "CHECKOUT",
    color: "#8b5cf6",
    attractiveness: 0.0,
    approachPoint: new THREE.Vector3(3.6, 0.75, 6), // west side, facing the register
  },
];
