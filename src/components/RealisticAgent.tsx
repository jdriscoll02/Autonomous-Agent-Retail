import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Persona } from "../constants/agents";
import { Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import {
  STORE_FIXTURES,
  NAV_NODES,
  NAV_NODE_MAP,
  type FixtureData,
  FixtureIds,
} from "../constants/store";
import type { AgentKinematics, MacroState } from "../types/types";
import { useAgentTracker } from "../hooks/useAgentTracker";
import type { AgentMap } from "../context/AgentTrackerContext";
import {
  computeAgentInteractionForce,
  computeObstacleForce,
  resolveAgentOverlap,
  resolveObstaclePenetration,
  sideBiasFromId,
} from "../lib/socialForce";
import {
  BELIEF_VARIANCE_CEILING,
  BELIEF_VARIANCE_FLOOR,
  SIGNAGE_SIGHT_RANGE,
  createInitialBelief,
  updateTargetBelief,
  type MentalMapBelief,
} from "../lib/cognitiveMap";

interface AgentProps {
  id: string;
  persona: Persona;
  startPos: THREE.Vector3;
  shoppingList: string[]; // fixture ids to visit, in order
  simSpeedRef: React.RefObject<number>; // shared global speed/pause control
}

// The original numbers (persona.speed, persona.patienceDecay, the 0.1/0.15
// lerp factors) were all tuned assuming a fixed 60fps. This constant lets us
// convert that "per-frame @ 60fps" tuning into real delta-time-correct
// behavior without needing to touch the persona constants file.
const FRAME_RATE_BASELINE = 60;

// Converts a "per-frame at 60fps" smoothing factor into a delta-time-correct
// one, so steering/turning feels identical regardless of actual frame rate.
function frameLerpAlpha(perFrameAlpha: number, dt: number): number {
  return 1 - Math.pow(1 - perFrameAlpha, dt * FRAME_RATE_BASELINE);
}

const FIXTURES_BY_ID = new Map(STORE_FIXTURES.map((f) => [f.id, f]));

// Full-height shelving and the promo stacks block sightlines / navigation
// edges.
const SIGHT_BLOCKER_BOXES: THREE.Box3[] = STORE_FIXTURES.filter(
  (f) => f.type === "SHELF" || f.type === "PROMO",
).map((f) => new THREE.Box3().setFromCenterAndSize(f.position, f.size));

// Everything an agent can physically walk into. Distinct from the sight
// blockers above because the checkout counter and exit are solid but short —
// you can see over them, you just can't walk through them.
const COLLIDER_BOXES: THREE.Box3[] = STORE_FIXTURES.map((f) =>
  new THREE.Box3().setFromCenterAndSize(f.position, f.size),
);
const COLLIDER_BOX_BY_ID = new Map(
  STORE_FIXTURES.map((f, i) => [f.id, COLLIDER_BOXES[i]]),
);

/* ============================================================================
 * AGENT "BRAIN" — pure functions operating on an agent's runtime state.
 * Kept outside the component so the useFrame body stays a thin dispatcher.
 * ==========================================================================*/
interface AgentRuntimeState {
  /** Live kinematic state published to the shared tracker. `pos` and `vel`
   *  below alias `kin.position` / `kin.velocity`, so neighbours always read
   *  this agent's current-frame values without any copying. */
  kin: AgentKinematics;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  patience: number;
  macroState: MacroState;
  shoppingList: string[]; // remaining fixture ids still to visit
  dwellTimer: number;
  decisionTimer: number;
  routeQueue: THREE.Vector3[]; // ordered waypoints for the current trip
  isImpulseBrowse: boolean; // true if the current browse stop is an unplanned promo visit
  /** Fixture the agent is currently walking up to. Excluded from obstacle
   *  repulsion so agents can actually reach the shelf they came for. */
  goalFixtureId: string | null;
  /** Fixed left/right passing preference, used to break head-on deadlocks. */
  sideBias: number;
  /** This agent's spatial belief about where each shopping-list fixture is,
   *  keyed by fixture id — see src/lib/cognitiveMap.ts. Only populated for
   *  fixtures actually routed to via a belief (not checkout/promo, which are
   *  always routed to exactly; see believedApproach). */
  beliefs: Map<string, MentalMapBelief>;
  _seekDir: THREE.Vector3; // scratch, reused every frame to avoid GC churn
  _forward: THREE.Vector3; // scratch
  _accel: THREE.Vector3; // scratch
  _agentForce: THREE.Vector3; // scratch
  _obstacleForce: THREE.Vector3; // scratch
  visibleAgentIds: string[];
}

function beginRouteToNextGoal(
  s: AgentRuntimeState,
  persona: Persona,
  agentId: string,
) {
  const nextId = s.shoppingList[0] ?? FixtureIds.CHECKOUT;

  const fixture =
    FIXTURES_BY_ID.get(nextId) ?? FIXTURES_BY_ID.get(FixtureIds.CHECKOUT)!;

  const isCheckoutTarget =
    fixture.id === FixtureIds.CHECKOUT || fixture.type === "CHECKOUT";

  s.macroState = isCheckoutTarget ? "CHECKOUT" : "SEARCH_ITEM";
  s.isImpulseBrowse = false;
  s.goalFixtureId = fixture.id;

  // Checkout is a known landmark regardless of how well an agent knows the
  // store — route to it exactly. Everything else routes to the agent's
  // current *belief* about where the fixture is, which may be off if they
  // don't know the layout well (see src/lib/cognitiveMap.ts).
  const routeTarget = isCheckoutTarget
    ? fixture
    : believedApproach(s, fixture, persona, agentId);

  const rawPath = planRoute(s.pos, routeTarget);
  s.routeQueue = smoothPath([s.pos, ...rawPath]);
}

// Returns a shallow copy of `fixture` with its approachPoint swapped for the
// agent's current spatial belief, creating that belief on first reference.
function believedApproach(
  s: AgentRuntimeState,
  fixture: FixtureData,
  persona: Persona,
  agentId: string,
): FixtureData {
  let belief = s.beliefs.get(fixture.id);
  if (!belief) {
    belief = createInitialBelief(agentId, fixture, persona);
    s.beliefs.set(fixture.id, belief);
  }
  return { ...fixture, approachPoint: belief.estimatedPos };
}

function findNearestNavNodeId(point: THREE.Vector3): string {
  let bestId = NAV_NODES[0].id;
  let bestDistSq = Infinity;
  for (const node of NAV_NODES) {
    const d = node.position.distanceToSquared(point);
    if (d < bestDistSq) {
      bestDistSq = d;
      bestId = node.id;
    }
  }
  return bestId;
}

// Dijkstra over the (tiny, 8-node) nav graph. Cheap enough to call whenever
// an agent picks a new goal rather than needing to cache/precompute routes.
function findShortestPath(startId: string, endId: string): string[] {
  const dist: Record<string, number> = {};
  const prev: Record<string, string | null> = {};
  const visited = new Set<string>();
  NAV_NODES.forEach((n) => {
    dist[n.id] = Infinity;
    prev[n.id] = null;
  });
  dist[startId] = 0;

  while (visited.size < NAV_NODES.length) {
    let currentId: string | null = null;
    let currentDist = Infinity;
    for (const n of NAV_NODES) {
      if (!visited.has(n.id) && dist[n.id] < currentDist) {
        currentDist = dist[n.id];
        currentId = n.id;
      }
    }
    if (currentId === null) break;
    visited.add(currentId);
    if (currentId === endId) break;

    const currentNode = NAV_NODE_MAP.get(currentId)!;
    for (const neighborId of currentNode.neighbors) {
      if (visited.has(neighborId)) continue;
      const neighborNode = NAV_NODE_MAP.get(neighborId)!;
      const edgeDist = currentNode.position.distanceTo(neighborNode.position);
      const alt = dist[currentId] + edgeDist;
      if (alt < dist[neighborId]) {
        dist[neighborId] = alt;
        prev[neighborId] = currentId;
      }
    }
  }

  const path: string[] = [];
  let cursor: string | null = endId;
  while (cursor) {
    path.unshift(cursor);
    cursor = prev[cursor];
  }
  return path[0] === startId ? path : [startId];
}

/* ============================================================================
 * TUNING CONSTANTS
 * ==========================================================================*/
const IMPULSE_MAX_RANGE = 7;
const IMPULSE_FOV_HALF_ANGLE = Math.PI / 3;
const IMPULSE_THRESHOLD = 0.22; // TODO: This should be at persona level
const CHECKOUT_PATIENCE_THRESHOLD = 0.15; // TODO: This should be at persona level
const AISLE_BASE_DWELL = 4.0;
const PROMO_BASE_DWELL = 3.0;
const ARRIVAL_RADIUS = 0.5;
const DECISION_INTERVAL = 0.2; // seconds between AI re-evaluations
const REFERENCE_SPEED = 1.2; // m/s treated as "average" pace for dwell scaling

/* ============================================================================
 * LOCOMOTION
 * With the power-law model in place, movement is a proper force integration
 * rather than a lerp toward a target: the goal contributes an attractive term,
 * neighbours and fixtures contribute repulsive ones, and the sum accelerates
 * the agent. Everything below is in real units — metres, seconds, m/s.
 * ==========================================================================*/

/** Physical body radius (matches the capsule mesh, plus a little). */
const AGENT_RADIUS = 0.34;

/** How quickly an agent converges on its preferred velocity. ~0.5s is the
 *  standard social-force relaxation time for walking pedestrians. */
const RELAXATION_TIME = 0.45;

/** Ceiling on total acceleration, so a pile-up can't fling anyone. */
const MAX_ACCELERATION = 30;

/** Headroom above the persona's comfortable pace for evasive manoeuvres —
 *  people briefly speed up to cut in front of someone. */
const MAX_SPEED_MULTIPLIER = 1.35;

/** Below this speed the velocity vector is too noisy to use as a heading, so
 *  the vision cone falls back to the mesh's facing direction. */
const MIN_HEADING_SPEED_SQ = 0.04;

const AGENT_VISION_RANGE = 6;
const AGENT_VISION_FOV_HALF_ANGLE = Math.PI / 2.2; // ~164° total, roughly human peripheral vision
function computeVisibleAgents(
  currentAgentId: string,
  currentPos: THREE.Vector3,
  forward: THREE.Vector3,
  allAgents: AgentMap,
  outVisibleIds: string[],
): string[] {
  outVisibleIds.length = 0;

  allAgents.forEach((other, otherId) => {
    if (otherId === currentAgentId) return;

    const dist = currentPos.distanceTo(other.position);
    if (dist > AGENT_VISION_RANGE) return;

    _scratchDir.subVectors(other.position, currentPos);
    const angle = forward.angleTo(_scratchDir);
    if (angle > AGENT_VISION_FOV_HALF_ANGLE) return;

    if (!hasLineOfSight(currentPos, other.position)) return;

    outVisibleIds.push(otherId);
  });

  return outVisibleIds;
}

// Reusable scratch objects for line-of-sight checks — avoids allocating new
// vectors/rays every time an agent's decision tick runs.
const _scratchDir = new THREE.Vector3();
const _scratchHit = new THREE.Vector3();
const _scratchRay = new THREE.Ray();

function hasLineOfSight(from: THREE.Vector3, to: THREE.Vector3): boolean {
  const dist = from.distanceTo(to);
  _scratchDir.subVectors(to, from).normalize();
  _scratchRay.set(from, _scratchDir);
  for (const box of SIGHT_BLOCKER_BOXES) {
    const hit = _scratchRay.intersectBox(box, _scratchHit);
    if (hit && _scratchHit.distanceTo(from) < dist - 0.05) {
      return false; // a shelf sits between the agent and the target
    }
  }
  return true;
}

function scaledDwell(baseSeconds: number, persona: Persona): number {
  // Slower personas (e.g. an elderly shopper) linger longer; faster ones
  // move on quicker. Clamped so no persona dwells for an absurd length.
  const scale = REFERENCE_SPEED / Math.max(0.5, persona.speed);
  return baseSeconds * THREE.MathUtils.clamp(scale, 0.5, 2.2);
}

function advanceAfterBrowsing(
  s: AgentRuntimeState,
  persona: Persona,
  agentId: string,
) {
  // Only check an item off the list if this browse stop was actually a
  // planned shopping-list item, not an impulse detour to the promo table.
  if (!s.isImpulseBrowse) {
    s.shoppingList.shift();
  }
  beginRouteToNextGoal(s, persona, agentId);
}

// Builds the full list of waypoints (nav nodes, then the fixture's exact
// approach point) an agent should walk through to reach a fixture.
function planRoute(
  fromPos: THREE.Vector3,
  fixture: FixtureData,
): THREE.Vector3[] {
  const startNodeId = findNearestNavNodeId(fromPos);
  const endNodeId = findNearestNavNodeId(fixture.approachPoint);
  const pathIds = findShortestPath(startNodeId, endNodeId);

  const waypoints: THREE.Vector3[] = [];

  // Check if we can skip the start node safely
  let startIndex = 0;
  if (pathIds.length > 1) {
    // const firstNodePos = NAV_NODE_MAP.get(pathIds[0])!.position;
    const secondNodePos = NAV_NODE_MAP.get(pathIds[1])!.position;

    // If we have line of sight to the 2nd node, skip the 1st node
    if (hasLineOfSight(fromPos, secondNodePos)) {
      startIndex = 1;
    }
  }

  for (let i = startIndex; i < pathIds.length; i++) {
    waypoints.push(NAV_NODE_MAP.get(pathIds[i])!.position.clone());
  }

  // Final destination
  waypoints.push(fixture.approachPoint.clone());
  return waypoints;
}

// Smooths out Dijkstras path finding to cut corners where possible
function smoothPath(path: THREE.Vector3[]): THREE.Vector3[] {
  if (path.length <= 2) return path;

  const smoothed: THREE.Vector3[] = [path[0]];
  let currentIdx = 0;

  while (currentIdx < path.length - 1) {
    let furthestVisible = currentIdx + 1;

    // Look as far ahead down the waypoint list as possible
    for (let i = currentIdx + 2; i < path.length; i++) {
      if (hasLineOfSight(path[currentIdx], path[i])) {
        furthestVisible = i;
      } else {
        break; // Stop checking once line-of-sight is broken by a shelf
      }
    }

    smoothed.push(path[furthestVisible]);
    currentIdx = furthestVisible;
  }

  return smoothed;
}

// Runs a few times a second (not every frame) — decides whether to force a
// checkout, or whether the promo table is worth diverting for right now.
function runDecisionTick(
  s: AgentRuntimeState,
  persona: Persona,
  agentQuaternion: THREE.Quaternion,
  agentId: string,
  allAgents: AgentMap,
) {
  if (s.macroState === "ABANDON") return;

  s._forward.set(0, 0, 1).applyQuaternion(agentQuaternion);
  computeVisibleAgents(
    agentId,
    s.pos,
    s._forward,
    allAgents,
    s.visibleAgentIds,
  );

  // --- ABANDONMENT CHECK ---
  // If patience is low AND they are heading to checkout (or contemplating checkout),
  // check if checkout is too crowded.
  if (
    s.patience < CHECKOUT_PATIENCE_THRESHOLD &&
    (s.macroState === "CHECKOUT" || s.shoppingList.length === 0)
  ) {
    const checkoutFixture = FIXTURES_BY_ID.get(FixtureIds.CHECKOUT);

    // Count how many total agents are crowding around the checkout counter (e.g., within 3.5 units)
    let agentsAtCheckout = 0;
    if (checkoutFixture) {
      allAgents.forEach((other, otherId) => {
        if (
          otherId !== agentId &&
          other.position.distanceTo(checkoutFixture.position) < 3.5
        ) {
          agentsAtCheckout++;
        }
      });
    }

    // If patience is depleted and checkout is congested, abandon ship
    if (agentsAtCheckout >= 2 && s.visibleAgentIds.length >= 2) {
      // TODO: We should add a queue system here to weight abandon chance
      const exitFixture = FIXTURES_BY_ID.get(FixtureIds.EXIT);
      s.macroState = "ABANDON";
      s.isImpulseBrowse = false;
      s.shoppingList = []; // Clear list so no more items are processed
      s.goalFixtureId = exitFixture?.id ?? null;
      s.routeQueue = exitFixture ? planRoute(s.pos, exitFixture) : [];
      return;
    }
  }

  // Patience override: once it runs low, abandon the list and head to the
  // register. We let an in-progress browse finish rather than yank the agent
  // away mid-pick.
  if (
    s.patience < CHECKOUT_PATIENCE_THRESHOLD &&
    s.macroState !== "CHECKOUT" &&
    s.macroState !== "BROWSE_FIXTURE"
  ) {
    beginForcedCheckout(s);
    return;
  }

  // Impulse consideration only makes sense while actively walking to find
  // an item — not while already committed to browsing/checkout/diverting.
  if (s.macroState !== "SEARCH_ITEM") return;

  // --- COGNITIVE MAP: spot the current goal's signage, correct the route ---
  // Only relevant while the agent still has an uncertain belief about the
  // goal — beginRouteToNextGoal never creates one for checkout, and once a
  // belief converges its variance sticks at BELIEF_VARIANCE_FLOOR, so this
  // is a single Map lookup + comparison in the common case.
  const goalFixture = s.goalFixtureId
    ? FIXTURES_BY_ID.get(s.goalFixtureId)
    : undefined;
  const belief = goalFixture && s.beliefs.get(goalFixture.id);
  if (goalFixture && belief && belief.variance > BELIEF_VARIANCE_FLOOR) {
    const dist = s.pos.distanceTo(goalFixture.position);
    _scratchDir.subVectors(goalFixture.position, s.pos);
    const angle = s._forward.angleTo(_scratchDir);

    if (
      dist <= SIGNAGE_SIGHT_RANGE &&
      angle <= AGENT_VISION_FOV_HALF_ANGLE &&
      hasLineOfSight(s.pos, goalFixture.position)
    ) {
      const visualClarity = THREE.MathUtils.clamp(
        1 - dist / SIGNAGE_SIGHT_RANGE,
        0.1,
        1,
      );
      const updated = updateTargetBelief(
        belief,
        goalFixture.approachPoint,
        dist,
        visualClarity,
      );
      s.beliefs.set(goalFixture.id, updated);

      // Only re-run Dijkstra when the correction actually points somewhere
      // new (a different nearest nav node) or the belief just converged —
      // a refinement that lands on the same node isn't worth a replan.
      const oldNode = findNearestNavNodeId(belief.estimatedPos);
      const newNode = findNearestNavNodeId(updated.estimatedPos);
      if (oldNode !== newNode || updated.variance === BELIEF_VARIANCE_FLOOR) {
        const rawPath = planRoute(s.pos, {
          ...goalFixture,
          approachPoint: updated.estimatedPos,
        });
        s.routeQueue = smoothPath([s.pos, ...rawPath]);
      }
    }
  }

  const promo = STORE_FIXTURES.find((f) => f.type === "PROMO");
  if (!promo) return;

  const distToPromo = promo.position.distanceTo(s.pos);
  if (distToPromo > IMPULSE_MAX_RANGE) return;

  s._seekDir.subVectors(promo.position, s.pos);
  const angleToPromo = s._forward.angleTo(s._seekDir);
  if (angleToPromo > IMPULSE_FOV_HALF_ANGLE) return; // outside field of view

  if (!hasLineOfSight(s.pos, promo.position)) return; // a shelf is blocking it

  // Multi-factor utility score: how visually appealing the promo is, how
  // impulse-prone this persona is, how close it is, and how much patience
  // is left to "spend" on a detour.
  const distanceFactor = THREE.MathUtils.clamp(
    1 - distToPromo / IMPULSE_MAX_RANGE,
    0,
    1,
  );
  const patienceFactor = THREE.MathUtils.smoothstep(
    s.patience,
    CHECKOUT_PATIENCE_THRESHOLD,
    0.6,
  );
  const impulseScore =
    promo.attractiveness *
    persona.impulseWeight *
    distanceFactor *
    patienceFactor;

  if (impulseScore > IMPULSE_THRESHOLD) {
    s.macroState = "IMPULSE_DIVERT";
    s.goalFixtureId = promo.id;
    s.routeQueue = planRoute(s.pos, promo);
  }
}

function beginForcedCheckout(s: AgentRuntimeState) {
  s.macroState = "CHECKOUT";
  s.isImpulseBrowse = false;
  s.goalFixtureId = FixtureIds.CHECKOUT;
  s.routeQueue = planRoute(s.pos, FIXTURES_BY_ID.get(FixtureIds.CHECKOUT)!);
}

function handleArrival(s: AgentRuntimeState, persona: Persona) {
  if (s.macroState === "IMPULSE_DIVERT") {
    s.macroState = "BROWSE_FIXTURE";
    s.isImpulseBrowse = true;
    s.dwellTimer = scaledDwell(PROMO_BASE_DWELL, persona);
  } else if (s.macroState === "SEARCH_ITEM") {
    s.macroState = "BROWSE_FIXTURE";
    s.isImpulseBrowse = false;
    s.dwellTimer = scaledDwell(AISLE_BASE_DWELL, persona);
  }
  // CHECKOUT arrivals have nowhere further to route to — the agent stops.
}

/** Stable pseudo-random value in [0, 1) derived from an agent id. */
function unitIntervalFromId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

export const RealisticAgent: React.FC<AgentProps> = ({
  id,
  persona,
  startPos,
  shoppingList,
  simSpeedRef,
}) => {
  const groupRef = useRef<THREE.Group>(null);
  const infoRef = useRef<HTMLDivElement>(null);

  const agentMapRef = useAgentTracker();

  // Lazily initialize the agent's runtime state exactly once (not on every
  // render) and immediately plan its first route.
  const stateRef = useRef<AgentRuntimeState | null>(null);
  if (stateRef.current === null) {
    // pos/vel alias the kinematics vectors rather than copying them, so
    // whatever this agent writes is immediately visible to every neighbour
    // reading the shared tracker.
    const kin: AgentKinematics = {
      position: startPos.clone(),
      velocity: new THREE.Vector3(),
      radius: AGENT_RADIUS,
    };
    const s: AgentRuntimeState = {
      kin,
      pos: kin.position,
      vel: kin.velocity,
      patience: 1,
      macroState: "SEARCH_ITEM",
      shoppingList: [...shoppingList],
      dwellTimer: 0,
      // Stagger agents' AI ticks. Derived from the id rather than Math.random
      // so it stays stable across re-renders — and so every agent gets its own
      // offset, which a module-level random constant did not.
      decisionTimer: unitIntervalFromId(id) * DECISION_INTERVAL,
      routeQueue: [],
      isImpulseBrowse: false,
      goalFixtureId: null,
      sideBias: sideBiasFromId(id),
      beliefs: new Map(),
      _seekDir: new THREE.Vector3(),
      _forward: new THREE.Vector3(),
      _accel: new THREE.Vector3(),
      _agentForce: new THREE.Vector3(),
      _obstacleForce: new THREE.Vector3(),
      visibleAgentIds: [],
    };
    beginRouteToNextGoal(s, persona, id);
    stateRef.current = s;
  }

  // Publish to the shared map on mount (rather than waiting for the first
  // frame) so neighbours can see this agent from the very first tick.
  useEffect(() => {
    const currentAgentMap = agentMapRef.current;
    const kin = stateRef.current!.kin;
    currentAgentMap?.set(id, kin);

    return () => {
      currentAgentMap?.delete(id);
    };
  }, [id, agentMapRef]);

  useFrame((_, rawDelta) => {
    const group = groupRef.current;
    const s = stateRef.current;
    if (!group || !s) return;

    // Keep the shared tracker pointing at this agent's live kinematics. The
    // map holds the object by reference, so this is only a re-registration
    // guard rather than a per-frame copy.
    if (agentMapRef.current && !agentMapRef.current.has(id)) {
      agentMapRef.current.set(id, s.kin);
    }

    const dt = rawDelta * simSpeedRef.current;
    if (dt === 0) return; // paused

    // ---- Patience: decays continuously, in real seconds ----
    s.patience = Math.max(
      0,
      s.patience - persona.patienceDecay * FRAME_RATE_BASELINE * dt,
    );

    // ---- "Brain": re-evaluate goals a few times a second, not every frame ----
    s.decisionTimer -= dt;
    if (s.decisionTimer <= 0) {
      s.decisionTimer = DECISION_INTERVAL + Math.random() * 0.1;
      runDecisionTick(s, persona, group.quaternion, id, agentMapRef.current);
    }

    // ---- "Body": dwell at a fixture, or walk the current route ----
    if (s.macroState === "BROWSE_FIXTURE") {
      // Visually rotate agent as they browse
      // Scales Math.sin output [-1, 1] into [0.05, 0.3]
      const minVariance = 0.05;
      const maxVariance = 0.3;
      const time = performance.now() * 0.001; // convert to seconds

      // Layer two sine waves at non-integer frequencies for pseudo-randomness
      const rawNoise = (Math.sin(time * 0.7) + Math.sin(time * 1.3)) * 0.5; // [-1, 1]
      const normalizedNoise = (rawNoise + 1) / 2; // [0, 1]

      const randomLookVariance = THREE.MathUtils.lerp(
        minVariance,
        maxVariance,
        normalizedNoise,
      );

      const lookPhase = (performance.now() / 600) % (Math.PI * 2);
      const browseBaseYaw = 1;
      group.rotation.y =
        browseBaseYaw + Math.sin(lookPhase) * randomLookVariance;

      // A browsing shopper is stationary — and, just as importantly, reads as
      // a static obstacle to everyone else. Zeroing the published velocity is
      // what makes neighbours route around them instead of extrapolating a
      // stale heading and walking straight through.
      s.vel.set(0, 0, 0);

      s.dwellTimer -= dt;
      if (s.dwellTimer <= 0) {
        advanceAfterBrowsing(s, persona, id);
      }
    } else if (s.routeQueue.length > 0) {
      // Retire every waypoint already reached. A loop rather than a single
      // shift because at high sim speeds an agent can clear more than one
      // waypoint in a frame.
      while (
        s.routeQueue.length > 0 &&
        s.pos.distanceTo(s.routeQueue[0]) < ARRIVAL_RADIUS
      ) {
        s.routeQueue.shift();
      }

      if (s.routeQueue.length === 0) {
        handleArrival(s, persona);
        s.vel.multiplyScalar(Math.max(0, 1 - dt / RELAXATION_TIME)); // ease to a stop
      } else {
        /* ------------------------------------------------------------------
         * POWER-LAW STEERING
         * Acceleration is the sum of three terms:
         *   1. goal attraction — relax toward the preferred velocity
         *   2. agent repulsion — power-law in time-to-collision
         *   3. fixture repulsion — same law, against static geometry
         * ----------------------------------------------------------------*/
        const target = s.routeQueue[0];

        // 1. Preferred velocity: straight at the next waypoint, at this
        //    persona's comfortable walking pace (m/s).
        s._seekDir.subVectors(target, s.pos);
        s._seekDir.y = 0;
        if (s._seekDir.lengthSq() > 1e-8) {
          s._seekDir.normalize().multiplyScalar(persona.speed);
        }
        s._accel.subVectors(s._seekDir, s.vel).divideScalar(RELAXATION_TIME);

        // Heading drives the anisotropic vision weighting. Use actual travel
        // direction while moving; fall back to which way the body is pointing
        // when nearly stopped, since a near-zero velocity has no usable
        // direction.
        if (s.vel.lengthSq() > MIN_HEADING_SPEED_SQ) {
          s._forward.copy(s.vel).setY(0).normalize();
        } else {
          s._forward.set(0, 0, 1).applyQuaternion(group.quaternion);
          s._forward.y = 0;
          s._forward.normalize();
        }

        // 2 & 3. Anticipatory repulsion.
        computeAgentInteractionForce(
          id,
          s.kin,
          s._forward,
          s.sideBias,
          agentMapRef.current,
          s._agentForce,
        );
        computeObstacleForce(
          s.kin,
          s._forward,
          s.sideBias,
          COLLIDER_BOXES,
          // The fixture being walked up to is not an obstacle to be avoided —
          // it's the destination. Repelling from it would stall the agent
          // just outside its own arrival radius.
          s.goalFixtureId
            ? (COLLIDER_BOX_BY_ID.get(s.goalFixtureId) ?? null)
            : null,
          s._obstacleForce,
        );

        s._accel.add(s._agentForce).add(s._obstacleForce);
        s._accel.y = 0;
        if (s._accel.lengthSq() > MAX_ACCELERATION * MAX_ACCELERATION) {
          s._accel.setLength(MAX_ACCELERATION);
        }

        // Semi-implicit Euler: integrate velocity first, then step position
        // with the updated velocity.
        s.vel.addScaledVector(s._accel, dt);
        s.vel.y = 0;

        const maxSpeed = persona.speed * MAX_SPEED_MULTIPLIER;
        if (s.vel.lengthSq() > maxSpeed * maxSpeed) {
          s.vel.setLength(maxSpeed);
        }
        s.pos.addScaledVector(s.vel, dt);

        if (s.vel.lengthSq() > 1e-4) {
          const facingAngle = Math.atan2(s.vel.x, s.vel.z);
          // Wrap the delta into [-pi, pi] before lerping, so a turn across the
          // -pi/pi seam takes the short way round instead of spinning back
          // through a full circle. The power law produces sharper, more
          // frequent course changes than the old seek did, which makes this
          // reachable rather than theoretical.
          const delta = Math.atan2(
            Math.sin(facingAngle - group.rotation.y),
            Math.cos(facingAngle - group.rotation.y),
          );
          group.rotation.y += delta * frameLerpAlpha(0.15, dt);
        }
      }
    } else {
      // Arrived and idle (e.g. standing at the checkout).
      s.vel.set(0, 0, 0);
    }

    // ---- Contact resolution -------------------------------------------
    // The power law is anticipatory, not a hard constraint, so it can be
    // beaten by a fast sim speed or a genuine crush. These run for every
    // agent every frame — including stationary ones, so a queue that builds
    // up at the checkout still shuffles apart instead of interpenetrating.
    resolveAgentOverlap(id, s.kin, agentMapRef.current);
    resolveObstaclePenetration(s.pos, s.kin.radius, COLLIDER_BOXES);
    group.position.copy(s.pos);

    // Direct DOM update, no React re-render.
    if (infoRef.current) {
      const goalBelief = s.goalFixtureId
        ? s.beliefs.get(s.goalFixtureId)
        : undefined;
      const confidencePct = goalBelief
        ? Math.round(
            100 *
              (1 -
                (goalBelief.variance - BELIEF_VARIANCE_FLOOR) /
                  (BELIEF_VARIANCE_CEILING - BELIEF_VARIANCE_FLOOR)),
          )
        : null;

      infoRef.current.innerHTML = `
        <strong>${id} (${persona.type})</strong><br/>
        State: <span style="color: #38bdf8">${s.macroState}</span><br/>
        Patience: ${(s.patience * 100).toFixed(0)}%
        Visible agents: ${s.visibleAgentIds.length}
        Items left: ${s.shoppingList.length > 0 ? s.shoppingList.length - 1 : 0}
        ${confidencePct !== null ? `<br/>Path confidence: ${confidencePct}%` : ""}
      `;
    }
  });

  return (
    <group ref={groupRef} position={startPos.toArray()}>
      {/* Body Mesh */}
      <mesh position={[0, 0.75, 0]}>
        <capsuleGeometry args={[0.3, 0.8, 4, 8]} />
        <meshStandardMaterial color={persona.color} />
      </mesh>

      {/* Facing / Eyes */}
      <mesh position={[0.1, 1.2, 0.25]}>
        <sphereGeometry args={[0.1]} />
        <meshStandardMaterial color="#ffffff" />
        <mesh position={[0, 0, 0.025]}>
          <sphereGeometry args={[0.08]} />
          <meshStandardMaterial color="black" />
        </mesh>
      </mesh>
      <mesh position={[-0.1, 1.2, 0.25]}>
        <sphereGeometry args={[0.1]} />
        <meshStandardMaterial color="#ffffff" />
        <mesh position={[0, 0, 0.025]}>
          <sphereGeometry args={[0.08]} />
          <meshStandardMaterial color="black" />
        </mesh>
      </mesh>

      {/* FOV Visualizer */}
      <group position={[0, 0.1, 0.3]}>
        <mesh position={[0, 0, 1.5]} rotation={[-Math.PI / 2, 0, 0]}>
          <coneGeometry
            args={[2, 3, 24, 1, true, -Math.PI / 3, (Math.PI * 2) / 3]}
          />
          <meshBasicMaterial
            color={persona.color}
            transparent
            opacity={0.12}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      </group>

      {/* Direct DOM Card */}
      <Html position={[0, 2.1, 0]} center scale={0.12}>
        <div
          ref={infoRef}
          style={{
            background: "rgba(15, 23, 42, 0.9)",
            color: "#fff",
            padding: "6px 8px",
            borderRadius: "4px",
            fontSize: "11px",
            fontFamily: "sans-serif",
            border: `1px solid ${persona.color}`,
            pointerEvents: "none",
            minWidth: "110px",
          }}
        />
      </Html>
    </group>
  );
};
