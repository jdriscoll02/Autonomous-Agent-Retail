import * as THREE from "three";
import type { Persona } from "../constants/agents";
import type { FixtureData } from "../constants/store";

/* ============================================================================
 * COGNITIVE MAPPING & SPATIAL UNCERTAINTY
 *
 * Dijkstra over NAV_NODES (see RealisticAgent.tsx) implies an agent has
 * perfect knowledge of exactly where every fixture is. Real shoppers don't —
 * they know roughly where "the aisle with X" is, wander toward the general
 * area, spot aisle signage as they get close, and correct course. This module
 * models that as a per-fixture Gaussian belief:
 *
 *     belief ~ N(mu_belief, sigma_belief^2)
 *
 * `sigma_belief` collapses the usual full 2x2 covariance matrix down to a
 * single scalar — isotropic circular uncertainty. Reasonable here: the store
 * floor is flat and roughly open-plan, so there's no structural reason an
 * agent would be more uncertain along one axis than the other.
 *
 * Spotting a fixture (FOV + line-of-sight + close enough to actually read
 * signage — checked by the caller, see RealisticAgent.tsx's runDecisionTick)
 * feeds a Bayesian/Kalman-style correction that pulls the belief toward the
 * observed position and shrinks its variance:
 *
 *     mu_new    = mu + K (x_sign - mu)
 *     sigma_new = (1 - K) sigma
 * ==========================================================================*/

export interface MentalMapBelief {
  fixtureId: string;
  /** Agent's current best guess at the fixture's approach point. */
  estimatedPos: THREE.Vector3;
  /** Uncertainty radius, in metres. Clamped at BELIEF_VARIANCE_FLOOR — once
   *  it lands there the belief has snapped to the true position (see
   *  updateTargetBelief) and there's nothing left to correct. */
  variance: number;
}

/** Least a shopper is ever off by, even once they've clearly spotted the
 *  fixture — nobody's mental fix is pixel-perfect. Also doubles as the
 *  "belief has converged" signal: callers can stop re-checking sightings for
 *  a fixture once its variance reads exactly this. */
export const BELIEF_VARIANCE_FLOOR = 0.2;

/** Widest a first guess can be, for a persona with zero store familiarity —
 *  enough to plausibly send them toward the wrong aisle at this store's
 *  scale, not to the far side of the building. */
export const BELIEF_VARIANCE_CEILING = 6.0;

/** Distance beyond which aisle signage isn't legible. Deliberately separate
 *  from (and wider than) an agent's people-vision range — signage is built
 *  to be read from further away than you'd recognise a face. */
export const SIGNAGE_SIGHT_RANGE = 10;

/* ---- Deterministic pseudo-randomness --------------------------------------
 * The initial belief offset has to be reproducible — same agent, same
 * fixture, same run — rather than drawn from Math.random(). Partly for
 * debuggability, but mainly because belief creation happens lazily on the
 * same render-time path as the rest of AgentRuntimeState's initial setup,
 * and React's purity rules forbid Math.random() there.
 * -------------------------------------------------------------------------*/
function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box-Muller sample from a string seed, scaled to a given standard
 *  deviation. Deterministic stand-in for drawing from N(0, sigma^2). */
function sampleGaussianOffset2D(seed: string, sigma: number): THREE.Vector3 {
  const rng = mulberry32(hashSeed(seed));
  const u1 = Math.max(rng(), 1e-6); // avoid log(0)
  const u2 = rng();
  const mag = Math.sqrt(-2 * Math.log(u1)) * sigma;
  const angle = u2 * Math.PI * 2;
  return new THREE.Vector3(mag * Math.cos(angle), 0, mag * Math.sin(angle));
}

/**
 * Seeds a fresh belief for a fixture the agent hasn't targeted before.
 * `persona.storeFamiliarity` (0 = first time in this store, 1 = knows it
 * cold) sets how wide the initial guess is — a regular's first guess at
 * "the cereal aisle" is already close; a stranger's might be the wrong side
 * of the store entirely.
 */
export function createInitialBelief(
  agentId: string,
  fixture: FixtureData,
  persona: Persona,
): MentalMapBelief {
  const variance = THREE.MathUtils.lerp(
    BELIEF_VARIANCE_CEILING,
    BELIEF_VARIANCE_FLOOR,
    THREE.MathUtils.clamp(persona.storeFamiliarity, 0, 1),
  );
  const offset = sampleGaussianOffset2D(
    `${agentId}:${fixture.id}:belief`,
    variance,
  );
  return {
    fixtureId: fixture.id,
    estimatedPos: fixture.approachPoint.clone().add(offset),
    variance,
  };
}

/**
 * Bayesian correction on spotting a fixture's signage. `sightDistance` and
 * `visualClarity` (0..1, higher = clearer) describe how good the sighting
 * was — closer and more square-on reads as clearer, and trusts the sighting
 * more. `sensorNoise` is the inverse of that trust: a distant, oblique
 * glimpse barely moves the belief, while a close, clear one all but confirms
 * the true position outright.
 */
export function updateTargetBelief(
  belief: MentalMapBelief,
  observedPos: THREE.Vector3,
  sightDistance: number,
  visualClarity: number,
): MentalMapBelief {
  const sensorNoise = Math.max(0.1, sightDistance * (1 - visualClarity));
  const kalmanGain = belief.variance / (belief.variance + sensorNoise);

  const estimatedPos = belief.estimatedPos
    .clone()
    .lerp(observedPos, kalmanGain);
  const variance = Math.max(
    BELIEF_VARIANCE_FLOOR,
    (1 - kalmanGain) * belief.variance,
  );

  // Once uncertainty has collapsed to the floor, treat the sighting as exact
  // rather than merely asymptotically approaching it forever — at that point
  // the agent can clearly read the sign and just knows where it is.
  const converged = variance <= BELIEF_VARIANCE_FLOOR;
  return {
    fixtureId: belief.fixtureId,
    estimatedPos: converged ? observedPos.clone() : estimatedPos,
    variance,
  };
}
