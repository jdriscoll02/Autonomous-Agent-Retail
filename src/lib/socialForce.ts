import * as THREE from "three";
import type { AgentKinematics } from "../types/types";

/* ============================================================================
 * POWER-LAW SOCIAL FORCE MODEL
 * (Karamouzas et al., "A Universal Power Law Governing Pedestrian Interactions")
 *
 * Distance-based repulsion is the wrong primitive for pedestrians: two people
 * walking shoulder-to-shoulder down an aisle at the same pace are close but
 * will never collide, while two people 6m apart on crossing paths absolutely
 * will. What people actually respond to is *time-to-collision* (tau), not
 * separation — so every interaction here is driven by tau.
 *
 * Interaction energy between a pair:
 *
 *     E(tau) = k * tau^-gamma * exp(-tau / tau0)
 *
 * and the force is its negative gradient with respect to the agent's position:
 *
 *     F = -dE/dtau * grad(tau)
 *       = [ k * tau^-gamma * exp(-tau/tau0) * (gamma/tau + 1/tau0) ]
 *         * (r_ij + tau * v_ij) / D
 *
 * The practical consequence is anticipation: forces ramp up seconds before a
 * conflict, so agents make small early course corrections instead of the
 * last-moment shoving you get from a proximity model.
 * ==========================================================================*/

export const POWER_LAW = {
  /** Repulsion strength. Scales the whole interaction; tuned so a head-on
   *  encounter at ~2s to collision produces an acceleration comparable to,
   *  but not overwhelming, the goal-seeking term. */
  k: 30,
  /** Power-law exponent. Empirical fits to real pedestrian data land in the
   *  1.5–2.0 range; higher values make agents hold off longer then react
   *  harder. */
  gamma: 1.8,
  /** Time horizon in seconds. Beyond roughly this far out, people simply
   *  don't bother avoiding each other yet. */
  tau0: 3.0,
  /** Peripheral awareness floor. An interaction directly behind the agent
   *  still registers at 15% strength; everything else is weighted by how far
   *  inside the forward cone it sits. */
  lambda: 0.15,
  /** tau is clamped to this before entering the energy term — tau^-gamma is
   *  unbounded as tau -> 0, and a contact that close is the penetration
   *  solver's problem, not the steering model's. */
  tauMin: 0.15,
  /** Hard cutoff on tau. exp(-2.5) is already under 10% so anything further
   *  out is not worth the arithmetic. */
  horizon: 7.5,
  /** Per-pair acceleration cap (m/s^2). Backstop for the grazing-collision
   *  case where D -> 0 and the gradient legitimately blows up. */
  maxPairForce: 25,
};

/** Extra breathing room, per agent, folded into the power-law radius only.
 *  Physical radii govern actual contact; this is the social buffer people
 *  steer to preserve but will happily give up in a crowd. */
export const PERSONAL_SPACE_PADDING = 0.22;

/** Neighbours further out than this are skipped outright. Well past the
 *  distance anything inside the tau horizon could be closing from. */
const NEIGHBOUR_CUTOFF = 10;
const NEIGHBOUR_CUTOFF_SQ = NEIGHBOUR_CUTOFF * NEIGHBOUR_CUTOFF;

/** How far ahead the second obstacle probe looks, in seconds. */
const OBSTACLE_PROBE_TIME = 1.0;

/** Fraction of a pairwise overlap each agent resolves. Both sides run their
 *  own update, so a half-push each separates the pair exactly once. */
const CONTACT_RELAXATION = 0.5;

/** Above this alignment (force pointing back down the agent's own heading)
 *  the interaction is effectively head-on and needs symmetry breaking. */
const HEAD_ON_ALIGNMENT = -0.85;
const HEAD_ON_SIDESTEP = 0.75;

const EPS = 1e-9;

// Module-level scratch. Every function here runs synchronously inside a single
// agent's frame update, so reusing these is safe and keeps the per-frame
// allocation count at zero.
const _rij = new THREE.Vector3();
const _vij = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _probe = new THREE.Vector3();
const _anchorA = new THREE.Vector3();
const _anchorB = new THREE.Vector3();
const _forceA = new THREE.Vector3();
const _forceB = new THREE.Vector3();
const _push = new THREE.Vector3();

/* ============================================================================
 * TIME TO COLLISION
 * ==========================================================================*/

// Solving ||r_ij + t*v_ij|| = R for t gives a*t^2 + 2b*t + c = 0. Note the
// half-b form: b here is r.v, not 2(r.v), which makes the discriminant
// b^2 - ac and the root (-b - sqrt(disc))/a.
const _ttc = { tau: Infinity, d: 0 };

/**
 * Time until two discs of combined radius `R` touch, assuming both hold their
 * current velocity. Also returns `d` — the discriminant root — because the
 * force gradient needs it and recomputing would mean a second sqrt.
 *
 * Infinity means the paths never intersect within R: either the pair is
 * separating, moving in parallel, or simply going to miss.
 */
function computeTimeToCollision(
  rij: THREE.Vector3,
  vij: THREE.Vector3,
  R: number,
) {
  const c = rij.dot(rij) - R * R;
  const a = vij.dot(vij);
  const b = rij.dot(vij);

  if (c <= 0) {
    // Already inside one another. Report an imminent collision rather than
    // feeding a negative c into the root and getting a nonsense tau.
    _ttc.tau = 0;
    _ttc.d = Math.sqrt(Math.max(b * b - a * c, EPS));
    return _ttc;
  }

  // b >= 0 means the separation is growing: they're moving apart or holding
  // station relative to each other, so no collision is pending.
  if (a < EPS || b >= 0) {
    _ttc.tau = Infinity;
    return _ttc;
  }

  const disc = b * b - a * c;
  if (disc <= 0) {
    _ttc.tau = Infinity; // closest approach is still wider than R
    return _ttc;
  }

  _ttc.d = Math.sqrt(disc);
  _ttc.tau = (-b - _ttc.d) / a;
  return _ttc;
}

/* ============================================================================
 * PAIRWISE FORCE
 * ==========================================================================*/

/**
 * Adds one interaction's force onto `out` and returns the magnitude applied.
 *
 * `rij` is (self - other) and `vij` is (self velocity - other velocity), both
 * flattened onto the XZ plane. `heading` must be a unit vector — it drives the
 * anisotropic vision weighting, so agents mostly ignore what's behind them.
 */
function accumulatePairForce(
  rij: THREE.Vector3,
  vij: THREE.Vector3,
  R: number,
  heading: THREE.Vector3,
  sideBias: number,
  out: THREE.Vector3,
): number {
  const distSq = rij.lengthSq();
  if (distSq < EPS) return 0; // exactly coincident — contact solver's job

  const { tau, d } = computeTimeToCollision(rij, vij, R);
  if (tau > POWER_LAW.horizon) return 0;

  const tauC = Math.max(tau, POWER_LAW.tauMin);

  // -dE/dtau for E = k * tau^-gamma * exp(-tau/tau0). Always positive, so it
  // pushes the agent away from the projected collision point.
  const energyGradient =
    POWER_LAW.k *
    Math.pow(tauC, -POWER_LAW.gamma) *
    Math.exp(-tauC / POWER_LAW.tau0) *
    (POWER_LAW.gamma / tauC + 1 / POWER_LAW.tau0);

  // grad(tau) w.r.t. this agent's position is (r_ij + tau*v_ij) / d — the
  // offset between the two agents at the moment of contact, which is exactly
  // the direction "away from where we're about to hit".
  _dir.copy(rij).addScaledVector(vij, tauC);
  _dir.y = 0;
  const gradLen = _dir.length();
  if (gradLen < EPS) {
    // Degenerate (dead-centre) contact: fall back to shoving straight apart.
    _dir.copy(rij).setY(0).normalize();
  } else {
    _dir.divideScalar(gradLen);
  }

  let magnitude =
    (energyGradient * (gradLen < EPS ? R : gradLen)) / Math.max(d, 1e-3);
  if (magnitude > POWER_LAW.maxPairForce) magnitude = POWER_LAW.maxPairForce;

  // --- Anisotropic vision cone -------------------------------------------
  // cos(phi) between where we're going and where the other party is. Directly
  // ahead -> full weight; directly behind -> lambda.
  const dist = Math.sqrt(distSq);
  const cosPhi = -(heading.x * rij.x + heading.z * rij.z) / dist;
  magnitude *=
    POWER_LAW.lambda + (1 - POWER_LAW.lambda) * (1 + cosPhi) * 0.5;

  if (magnitude < EPS) return 0;

  // --- Symmetry breaking --------------------------------------------------
  // A perfectly head-on encounter produces a force pointing straight back down
  // the agent's own heading: pure braking, with no lateral component to
  // actually get past. Real pedestrians resolve this by consistently favouring
  // one side, so each agent carries a fixed handedness.
  if (_dir.dot(heading) < HEAD_ON_ALIGNMENT) {
    _perp
      .set(heading.z, 0, -heading.x)
      .multiplyScalar(sideBias * HEAD_ON_SIDESTEP);
    _dir.add(_perp).normalize();
  }

  out.addScaledVector(_dir, magnitude);
  return magnitude;
}

/* ============================================================================
 * PUBLIC API
 * ==========================================================================*/

/**
 * Stable per-agent passing preference (+1 / -1) derived from the agent id, so
 * a given agent always sidesteps the same way across runs.
 */
export function sideBiasFromId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return (hash & 1) === 0 ? 1 : -1;
}

/** Sum of power-law forces from every other agent in the shared tracker. */
export function computeAgentInteractionForce(
  selfId: string,
  self: AgentKinematics,
  heading: THREE.Vector3,
  sideBias: number,
  agents: Map<string, AgentKinematics>,
  out: THREE.Vector3,
): THREE.Vector3 {
  out.set(0, 0, 0);

  agents.forEach((other, otherId) => {
    if (otherId === selfId) return;

    _rij.subVectors(self.position, other.position);
    _rij.y = 0;
    if (_rij.lengthSq() > NEIGHBOUR_CUTOFF_SQ) return;

    _vij.subVectors(self.velocity, other.velocity);
    _vij.y = 0;

    accumulatePairForce(
      _rij,
      _vij,
      self.radius + other.radius + 2 * PERSONAL_SPACE_PADDING,
      heading,
      sideBias,
      out,
    );
  });

  return out;
}

/**
 * Power-law force against one static contact point, treated as a stationary
 * zero-radius neighbour. Returns the magnitude so callers can pick between
 * competing contact points.
 */
function obstacleForceAt(
  self: AgentKinematics,
  anchor: THREE.Vector3,
  heading: THREE.Vector3,
  sideBias: number,
  out: THREE.Vector3,
): number {
  out.set(0, 0, 0);

  _rij.subVectors(self.position, anchor);
  _rij.y = 0;
  _vij.copy(self.velocity);
  _vij.y = 0;

  return accumulatePairForce(
    _rij,
    _vij,
    self.radius + PERSONAL_SPACE_PADDING,
    heading,
    sideBias,
    out,
  );
}

/**
 * Sum of power-law forces from static fixtures. Each box contributes via its
 * nearest surface point, which gives the right behaviour for free: walking
 * parallel to a shelf yields tau = Infinity and therefore no force, while
 * angling into one ramps up smoothly.
 *
 * `skipBox` lets the caller exclude whatever fixture the agent is currently
 * walking up to — a shopper heading for a shelf is trying to end up right
 * against it, and repelling them from their own destination would stall the
 * approach short of the arrival radius.
 */
export function computeObstacleForce(
  self: AgentKinematics,
  heading: THREE.Vector3,
  sideBias: number,
  boxes: readonly THREE.Box3[],
  skipBox: THREE.Box3 | null,
  out: THREE.Vector3,
): THREE.Vector3 {
  out.set(0, 0, 0);
  _probe.copy(self.position).addScaledVector(self.velocity, OBSTACLE_PROBE_TIME);

  for (const box of boxes) {
    if (box === skipBox) continue;

    // Two candidate contact points: the nearest surface point right now, and
    // the nearest one to where the agent is heading. Using only the former
    // misses shelf corners approached at a shallow angle, where the current
    // nearest point sits on a face the agent is moving parallel to.
    _anchorA.copy(self.position).clamp(box.min, box.max);
    _anchorB.copy(_probe).clamp(box.min, box.max);

    const magA = obstacleForceAt(self, _anchorA, heading, sideBias, _forceA);
    const magB = obstacleForceAt(self, _anchorB, heading, sideBias, _forceB);
    out.add(magA >= magB ? _forceA : _forceB);
  }

  return out;
}

/* ============================================================================
 * CONTACT RESOLUTION
 * The power law is anticipatory, not a hard constraint — at high sim speeds or
 * in a genuine crush it can be overwhelmed. These two passes are the backstop
 * that keeps agents out of each other and out of the furniture.
 * ==========================================================================*/

/** Pushes `self` out of any overlapping neighbour. Mutates self.position. */
export function resolveAgentOverlap(
  selfId: string,
  self: AgentKinematics,
  agents: Map<string, AgentKinematics>,
): void {
  agents.forEach((other, otherId) => {
    if (otherId === selfId) return;

    _push.subVectors(self.position, other.position);
    _push.y = 0;

    const minDist = self.radius + other.radius;
    const distSq = _push.lengthSq();
    if (distSq >= minDist * minDist) return;

    if (distSq < EPS) {
      // Perfectly coincident. Break the tie deterministically rather than
      // leaving the pair welded together.
      self.position.x += minDist * 0.5;
      return;
    }

    const dist = Math.sqrt(distSq);
    self.position.addScaledVector(
      _push.divideScalar(dist),
      (minDist - dist) * CONTACT_RELAXATION,
    );
  });
}

/** Pushes a position out of any fixture it has penetrated. Mutates `pos`. */
export function resolveObstaclePenetration(
  pos: THREE.Vector3,
  radius: number,
  boxes: readonly THREE.Box3[],
): void {
  for (const box of boxes) {
    _anchorA.copy(pos).clamp(box.min, box.max);

    // Y is ignored so agents get pushed sideways out of a shelf rather than
    // popping up on top of it.
    const dx = pos.x - _anchorA.x;
    const dz = pos.z - _anchorA.z;
    const distSq = dx * dx + dz * dz;
    if (distSq >= radius * radius) continue;

    if (distSq > EPS) {
      const dist = Math.sqrt(distSq);
      const overlap = radius - dist;
      pos.x += (dx / dist) * overlap;
      pos.z += (dz / dist) * overlap;
    } else {
      // Dead centre inside the box: eject along whichever axis is closest to
      // an edge, so the agent leaves by the nearest wall.
      const toMinX = pos.x - box.min.x;
      const toMaxX = box.max.x - pos.x;
      const toMinZ = pos.z - box.min.z;
      const toMaxZ = box.max.z - pos.z;
      const smallest = Math.min(toMinX, toMaxX, toMinZ, toMaxZ);
      if (smallest === toMinX) pos.x = box.min.x - radius;
      else if (smallest === toMaxX) pos.x = box.max.x + radius;
      else if (smallest === toMinZ) pos.z = box.min.z - radius;
      else pos.z = box.max.z + radius;
    }
  }
}
