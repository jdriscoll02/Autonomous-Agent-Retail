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
import type { MacroState } from "../types/types";
import { useAgentTracker } from "../hooks/useAgentTracker";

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

// Only full-height shelving blocks sightlines / navigation edges — the promo
// table and checkout counter are low enough that they don't occlude vision.
const SHELF_BOXES: THREE.Box3[] = STORE_FIXTURES.filter(
  (f) => f.type === "SHELF" || f.type === "PROMO",
).map((f) => new THREE.Box3().setFromCenterAndSize(f.position, f.size));

/* ============================================================================
 * AGENT "BRAIN" — pure functions operating on an agent's runtime state.
 * Kept outside the component so the useFrame body stays a thin dispatcher.
 * ==========================================================================*/
interface AgentRuntimeState {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  patience: number;
  macroState: MacroState;
  shoppingList: string[]; // remaining fixture ids still to visit
  dwellTimer: number;
  decisionTimer: number;
  routeQueue: THREE.Vector3[]; // ordered waypoints for the current trip
  isImpulseBrowse: boolean; // true if the current browse stop is an unplanned promo visit
  _seekDir: THREE.Vector3; // scratch, reused every frame to avoid GC churn
  _forward: THREE.Vector3; // scratch
  visibleAgentIds: string[];
}

function beginRouteToNextGoal(s: AgentRuntimeState) {
  const nextId = s.shoppingList[0] ?? FixtureIds.CHECKOUT;

  const fixture =
    FIXTURES_BY_ID.get(nextId) ?? FIXTURES_BY_ID.get(FixtureIds.CHECKOUT)!;

  const isCheckoutTarget =
    fixture.id === FixtureIds.CHECKOUT || fixture.type === "CHECKOUT";

  s.macroState = isCheckoutTarget ? "CHECKOUT" : "SEARCH_ITEM";
  s.isImpulseBrowse = false;

  const rawPath = planRoute(s.pos, fixture);
  s.routeQueue = smoothPath([s.pos, ...rawPath]);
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
const REFERENCE_SPEED = 2.5; // persona speed treated as "average" pace for dwell scaling

// Used to fake a lightweight version of RVO2
const PERSONAL_SPACE_RADIUS = 1.5; // distance at which agents start giving way
const AVOIDANCE_STRENGTH = 12.0; // how aggressively they push apart
function computeAgentAvoidance(
  currentAgentId: string,
  currentPos: THREE.Vector3,
  allAgents: Map<string, THREE.Vector3>, // Store reference to all agents' current positions
  outAvoidForce: THREE.Vector3,
): THREE.Vector3 {
  outAvoidForce.set(0, 0, 0);
  const tempVec = new THREE.Vector3();

  allAgents.forEach((otherPos, otherId) => {
    if (otherId === currentAgentId) return;

    const dist = currentPos.distanceTo(otherPos);
    if (dist < PERSONAL_SPACE_RADIUS && dist > 0.001) {
      // Repulsion force scales inversely with distance
      const overlap = PERSONAL_SPACE_RADIUS - dist;
      tempVec
        .subVectors(currentPos, otherPos)
        .normalize()
        .multiplyScalar(overlap * AVOIDANCE_STRENGTH);
      outAvoidForce.add(tempVec);
    }
  });

  return outAvoidForce;
}
const _scratchClosestPoint = new THREE.Vector3();

function resolveFixtureCollisions(pos: THREE.Vector3): void {
  for (const box of SHELF_BOXES) {
    // Find the closest point on the Box AABB to the agent's center
    _scratchClosestPoint.copy(pos).clamp(box.min, box.max);

    // Ignore Y axis so agents don't pop up onto top of shelves
    const dx = pos.x - _scratchClosestPoint.x;
    const dz = pos.z - _scratchClosestPoint.z;
    const distSq = dx * dx + dz * dz;

    // If agent center is inside radius, push out along penetration vector
    if (distSq < PERSONAL_SPACE_RADIUS * PERSONAL_SPACE_RADIUS) {
      const dist = Math.sqrt(distSq);

      if (dist > 0.0001) {
        const overlap = PERSONAL_SPACE_RADIUS - dist;
        pos.x += (dx / dist) * overlap;
        pos.z += (dz / dist) * overlap;
      } else {
        // Fallback: If agent is somehow perfectly centered inside a box, push out X
        pos.x += PERSONAL_SPACE_RADIUS;
      }
    }
  }
}

const AGENT_VISION_RANGE = 6;
const AGENT_VISION_FOV_HALF_ANGLE = Math.PI / 2.2; // ~164° total, roughly human peripheral vision
function computeVisibleAgents(
  currentAgentId: string,
  currentPos: THREE.Vector3,
  forward: THREE.Vector3,
  allAgents: Map<string, THREE.Vector3>,
  outVisibleIds: string[],
): string[] {
  outVisibleIds.length = 0;

  allAgents.forEach((otherPos, otherId) => {
    if (otherId === currentAgentId) return;

    const dist = currentPos.distanceTo(otherPos);
    if (dist > AGENT_VISION_RANGE) return;

    _scratchDir.subVectors(otherPos, currentPos);
    const angle = forward.angleTo(_scratchDir);
    if (angle > AGENT_VISION_FOV_HALF_ANGLE) return;

    if (!hasLineOfSight(currentPos, otherPos)) return;

    outVisibleIds.push(otherId);
  });

  return outVisibleIds;
}

// Reusable scratch objects for line-of-sight checks — avoids allocating new
// vectors/rays every time an agent's decision tick runs.
const _scratchDir = new THREE.Vector3();
const _scratchHit = new THREE.Vector3();
const _scratchRay = new THREE.Ray();

const AVOID_RAYS = [
  new THREE.Vector3(0, 0, 1), // Center forward
  new THREE.Vector3(0.5, 0, 0.866).normalize(), // 30 deg Right
  new THREE.Vector3(-0.5, 0, 0.866).normalize(), // 30 deg Left
];
const LOOKAHEAD_DIST = 1.2;

function computeShelfAvoidance(
  pos: THREE.Vector3,
  facingQuat: THREE.Quaternion,
  outForce: THREE.Vector3,
): THREE.Vector3 {
  outForce.set(0, 0, 0);

  for (const rayOffset of AVOID_RAYS) {
    // Rotate ray to match agent orientation
    _scratchDir.copy(rayOffset).applyQuaternion(facingQuat);
    _scratchRay.set(pos, _scratchDir);

    for (const box of SHELF_BOXES) {
      const hit = _scratchRay.intersectBox(box, _scratchHit);
      if (hit) {
        const dist = _scratchHit.distanceTo(pos);
        if (dist < LOOKAHEAD_DIST) {
          // Calculate pushback strength based on proximity
          const forceMag = (LOOKAHEAD_DIST - dist) * 8.0;

          // Push perpendicular to the hit normal / away from box center
          const boxCenter = box.getCenter(_scratchDir);
          const pushDir = _scratchHit.subVectors(pos, boxCenter);
          pushDir.y = 0; // Keep movement on 2D floor plane
          pushDir.normalize().multiplyScalar(forceMag);

          outForce.add(pushDir);
        }
      }
    }
  }

  return outForce;
}

function hasLineOfSight(from: THREE.Vector3, to: THREE.Vector3): boolean {
  const dist = from.distanceTo(to);
  _scratchDir.subVectors(to, from).normalize();
  _scratchRay.set(from, _scratchDir);
  console.log("Has intersect", to);
  for (const box of SHELF_BOXES) {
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

function advanceAfterBrowsing(s: AgentRuntimeState) {
  // Only check an item off the list if this browse stop was actually a
  // planned shopping-list item, not an impulse detour to the promo table.
  if (!s.isImpulseBrowse) {
    s.shoppingList.shift();
  }
  beginRouteToNextGoal(s);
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
  allAgents: Map<string, THREE.Vector3>,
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
      allAgents.forEach((otherPos, otherId) => {
        if (
          otherId !== agentId &&
          otherPos.distanceTo(checkoutFixture.position) < 3.5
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
    s.routeQueue = planRoute(s.pos, promo);
  }
}

function beginForcedCheckout(s: AgentRuntimeState) {
  s.macroState = "CHECKOUT";
  s.isImpulseBrowse = false;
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

const randomDecision = Math.random();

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
  // Register and cleanup agent from shared map on mount/unmount
  useEffect(() => {
    const currentAgentMap = agentMapRef.current;

    return () => {
      currentAgentMap?.delete(id);
    };
  }, [id, agentMapRef]);

  // Lazily initialize the agent's runtime state exactly once (not on every
  // render) and immediately plan its first route.
  const stateRef = useRef<AgentRuntimeState | null>(null);
  if (stateRef.current === null) {
    const s: AgentRuntimeState = {
      pos: startPos.clone(),
      vel: new THREE.Vector3(),
      patience: 1,
      macroState: "SEARCH_ITEM",
      shoppingList: [...shoppingList],
      dwellTimer: 0,
      decisionTimer: randomDecision * DECISION_INTERVAL, // stagger agents' AI ticks
      routeQueue: [],
      isImpulseBrowse: false,
      _seekDir: new THREE.Vector3(),
      _forward: new THREE.Vector3(),
      visibleAgentIds: [],
    };
    beginRouteToNextGoal(s);
    stateRef.current = s;
  }

  useFrame((_, rawDelta) => {
    const group = groupRef.current;
    const s = stateRef.current;
    if (!group || !s) return;

    // UPDATE LIVE POSITION IN SHARED TRACKER
    if (agentMapRef.current) {
      agentMapRef.current.set(id, s.pos);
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

      s.dwellTimer -= dt;
      if (s.dwellTimer <= 0) {
        advanceAfterBrowsing(s);
      }
    } else if (s.routeQueue.length > 0) {
      const target = s.routeQueue[0];
      const distToTarget = s.pos.distanceTo(target);

      if (distToTarget < ARRIVAL_RADIUS) {
        s.routeQueue.shift();
        if (s.routeQueue.length === 0) {
          handleArrival(s, persona);
        }
      } else {
        // Seek steering, with persona.speed treated as "units/sec" (scaled
        // by FRAME_RATE_BASELINE).
        s._seekDir
          .subVectors(target, s.pos)
          .normalize()
          .multiplyScalar(persona.speed * FRAME_RATE_BASELINE);

        const avoidForce = computeAgentAvoidance(
          id,
          s.pos,
          agentMapRef.current,
          _scratchDir,
        );

        const shelfAvoidForce = computeShelfAvoidance(
          s.pos,
          group.quaternion,
          new THREE.Vector3(),
        );

        // Blend Preferred Velocity + Avoidance Velocity (Truncate to max speed)
        s._seekDir.add(avoidForce).add(shelfAvoidForce);
        if (
          s._seekDir.lengthSq() >
          (persona.speed * FRAME_RATE_BASELINE) ** 2
        ) {
          s._seekDir
            .normalize()
            .multiplyScalar(persona.speed * FRAME_RATE_BASELINE);
        }

        const velSmoothing = frameLerpAlpha(0.1, dt);
        s.vel.lerp(s._seekDir, velSmoothing);
        s.pos.addScaledVector(s.vel, dt);

        resolveFixtureCollisions(s.pos);

        group.position.copy(s.pos);

        if (s.vel.lengthSq() > 0.0001) {
          const facingAngle = Math.atan2(s.vel.x, s.vel.z);
          const rotSmoothing = frameLerpAlpha(0.15, dt);
          // NOTE: a plain lerp isn't angle-aware, so a turn that crosses the
          // -pi/pi boundary can spin the long way round. Not an issue on
          // this nav graph's turn angles, but worth fixing with a
          // quaternion slerp if we extend the graph later.
          group.rotation.y = THREE.MathUtils.lerp(
            group.rotation.y,
            facingAngle,
            rotSmoothing,
          );
        }
      }
    }

    // Direct DOM update, no React re-render.
    if (infoRef.current) {
      infoRef.current.innerHTML = `
        <strong>${id} (${persona.type})</strong><br/>
        State: <span style="color: #38bdf8">${s.macroState}</span><br/>
        Patience: ${(s.patience * 100).toFixed(0)}%
        Visible agents: ${s.visibleAgentIds.length}
        Items left: ${s.shoppingList.length > 0 ? s.shoppingList.length - 1 : 0}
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
