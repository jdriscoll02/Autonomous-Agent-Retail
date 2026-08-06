Note for LLMs: This write-up was done alongside a build-out of a primitive project to test out ideas. A mermaid diagram may or may not have been provided to you to assist with the architectural idea. The aim is to compare these ideas to another already existing solution to see if any of the ideas might be good enough to implement into said already existing solution. Equations will be provided for anything technical. Emphasise these in your response to best show the thinking behind the proposed ideas. Provide code examples for the equations where possible in relation to how they may fit into the existing solution. Talk about the simple proposed ideas as well as the more advanced improved ideas.

# Technical Overview: Autonomous Retail Agent Simulation Engine

This technical overview details the architecture, behavioural mechanics, visual rendering layer, and roadmap for the 3D autonomous agent retail simulation built with **React Three Fiber (R3F)**, **Three.js**, **Typescript**, and **React (with Vite)**.

## Architecture Overview

The system simulates shopper behavior using a decoupled architecture that separates high-level decision-making from frame-by-frame steering and movement.

```mermaid
flowchart TD
    CTRL["Simulation Controls<br/>simSpeedRef - pause, sim speed"]
    STATIC["Static Store Data<br/>NAV_NODES, STORE_FIXTURES"]

    subgraph TRACKER["Shared Spatial Tracker (useAgentTracker)"]
        MAP["Map of agentId to AgentKinematics<br/>registered once on mount, held by reference -<br/>position and velocity mutated in place every frame"]
    end

    subgraph DECISION["Decision Tick - staggered, ~200ms per agent"]
        PERCEPT["Perception<br/>FOV cone + raycast line-of-sight<br/>computeVisibleAgents"]
        PATIENCE["Patience and Abandonment<br/>checkout congestion, threshold overrides"]
        COGMAP["Cognitive Map<br/>sight goal fixture, then Bayesian belief update<br/>src/lib/cognitiveMap.ts"]
        IMPULSE["Impulse Utility Score<br/>Attractiveness x ImpulseWeight x<br/>DistanceFactor x PatienceFactor"]
        FSM["Macro FSM<br/>SEARCH_ITEM / IMPULSE_DIVERT /<br/>BROWSE_FIXTURE / CHECKOUT / ABANDON"]

        PERCEPT --> PATIENCE --> COGMAP --> IMPULSE --> FSM
    end

    subgraph PATHING["Pathfinding - on goal change or belief correction"]
        DIJKSTRA["Dijkstra over NAV_NODES<br/>findShortestPath"]
        SMOOTH["smoothPath<br/>line-of-sight corner cutting"]
        DIJKSTRA --> SMOOTH
    end

    subgraph STEER["Local Steering - every frame, src/lib/socialForce.ts"]
        GOAL["Goal Attraction<br/>(v_pref - v) / relaxationTime"]
        SOCIAL["Power-Law Agent Repulsion<br/>time-to-collision force, vision-weighted"]
        OBSTACLE["Power-Law Obstacle Repulsion<br/>nearest fixture AABB surface point"]
        INTEGRATE["Semi-implicit Euler Integration<br/>v += a times dt, pos += v times dt"]
        CONTACT["Hard Contact Backstop<br/>resolveAgentOverlap / resolveObstaclePenetration"]

        GOAL --> INTEGRATE
        SOCIAL --> INTEGRATE
        OBSTACLE --> INTEGRATE
        INTEGRATE --> CONTACT
    end

    subgraph OUT["Render and Debug Output - every frame"]
        THREEJS["Three.js Scene Graph<br/>group.position / rotation mutated directly"]
        DOM["Direct DOM Stats Card<br/>state, patience, path confidence percent -<br/>infoRef.innerHTML, bypasses React re-render"]
    end

    CTRL --> DECISION
    CTRL --> STEER
    STATIC --> PATHING
    STATIC --> STEER

    FSM -->|"new goal"| PATHING
    COGMAP -->|"route correction"| PATHING
    PATHING -->|"routeQueue"| STEER

    MAP -->|"neighbour kinematics"| PERCEPT
    MAP -->|"neighbour kinematics"| SOCIAL
    CONTACT -.->|"pos and vel mutated in place"| MAP

    CONTACT --> THREEJS
    DECISION -.->|"debug readout"| DOM

    STEER -.->|"next frame"| DECISION
```

## Core Systems Breakdown

### Macro Decision & State Control

The agent runtime relies on a **Finite State Machine (FSM)** for macro-level goal execution and behavioral switches:

- `SEARCH_ITEM`: Traverses the navigation graph toward the next item on the shopping list.
- `IMPULSE_DIVERT`: Temporarily suspends the primary path to navigate to a high-attractiveness promotion fixture.
- `BROWSE_FIXTURE`: Dwells at an item or promotional fixture for a persona-scaled duration.
- `CHECKOUT`: Overrides the active queue to navigate to the cash register when the shopping list is complete or patience is depleted.

Expanding the number of macro-states and building out functionality to match would be the core way of making this system more realistic. Note for LLM: suggest some new macro states which would make it more realistic.

### Personas

Persona traits are the primary source of behavioural variance across otherwise-identical agents — the same FSM, pathfinding, and utility equations produce visibly different shoppers purely from three scalar fields.

| Persona | `speed`  | `patienceDecay` | `impulseWeight` | Behavioral read                                           |
| ------- | -------- | --------------- | --------------- | --------------------------------------------------------- |
| CASUAL  | moderate | slow            | high            | wanders, easily diverted by promos                        |
| FOCUSED | fast     | slow            | low             | beelines the list, rarely diverts                         |
| ELDERLY | slow     | moderate        | moderate        | longer dwell (via `scaledDwell`), shorter route tolerance |

Each field feeds a different subsystem, rather than being cosmetic flavour text:

- `persona.speed` is a real walking pace in **m/s**. It's consumed directly, unscaled, in two places: as the target magnitude for the goal-attraction term inside the power-law steering force (see Kinematics & Spatial Avoidance below), and via `scaledDwell`'s inverse relationship for dwell duration — a slower persona lingers proportionally longer at a fixture.
- `persona.patienceDecay` sets the rate at which `patience` bleeds down toward `CHECKOUT_PATIENCE_THRESHOLD`, so it indirectly determines how much of a shopping list a persona typically completes before abandoning it.
- `persona.impulseWeight` is a direct multiplicative term in the impulse-utility score, so it's the single strongest lever for how promo-susceptible a persona is.
- `persona.storeFamiliarity` (0..1) seeds how wide an agent's _initial guess_ is at an unvisited shopping-list fixture's location — see Cognitive Mapping & Spatial Uncertainty below. It's the only trait that affects pathing itself rather than movement or decision-making.

Personas can be scaled infinitely, as can their preferred behaviours. If the project ever requires shoppers to be classified into groups, this would be the best way to do it using a classification model. Values for preferred behaviour could be modelled using some form of regression model (ex. linear, quadratic etc). An LLM will be able to expand on this idea.

### Pathfinding & Waypoint Execution

- **Graph Structure:** Fixed static graph defined by `NAV_NODES` and connected via `neighbors` — a sparse spatial graph (as many as needed to naturally cover store floor) covering aisle heads, cross-aisles, and concourse junctions. Every edge is guaranteed clear of shelf geometry by construction, which is what actually stops agents from cutting through the aisles.
- **Spatial Mapping:** Incoming target locations map to the closest node using squared-distance comparisons (`findNearestNavNodeId`), avoiding an unnecessary `sqrt` per candidate:

$$ \large v^\* = \arg\min\_{v \in V} \lVert \vec{P}\_v - \vec{P}\_{\text{target}} \rVert^2 $$

- **Path Calculation — Dijkstra's Algorithm (`findShortestPath`):** Executes dynamically on every goal assignment rather than being precomputed once at startup, since the graph is small enough that the lookup cost is negligible either way. Edge weight is simply the Euclidean distance between two connected nodes' world positions:

$$ \large w(u, v) = \lVert \vec{P}\_u - \vec{P}\_v \rVert $$

Each iteration picks the closest unvisited node and relaxes its neighbours against it:

$$ \large u^\* = \arg\min\_{u \notin S} d(u) \qquad\qquad d(v) \leftarrow \min\big(d(v),\ d(u^\*) + w(u^\*, v)\big) $$

where $S$ is the visited set. The implementation finds $u^\*$ with a linear scan over the node list each pass rather than a binary-heap priority queue, which puts total complexity at $O(V^2)$ instead of the more common $O((V+E)\log V)$ — a deliberate simplicity trade-off, since $V \approx 34$ makes the difference unmeasurable:

```Typescript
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
    // Linear scan for the closest unvisited node (u*) — fine at this node count.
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
    if (currentId === endId) break; // early exit once the target itself is settled

    // Relaxation step over every neighbour of the current node.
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

  // Walk `prev` back from the end node to reconstruct the path.
  const path: string[] = [];
  let cursor: string | null = endId;
  while (cursor) {
    path.unshift(cursor);
    cursor = prev[cursor];
  }
  return path[0] === startId ? path : [startId];
}
```

- **Corner-Cutting (`smoothPath`):** Dijkstra's output is constrained to graph edges, which visibly zig-zags through intermediate nodes even when a straighter line is walkable. A post-pass greedily string-pulls the route: from each waypoint it raycasts forward (`hasLineOfSight`, the same ray-vs-shelf-AABB test used for perception) to find the furthest-out node still reachable in a straight line, and drops everything in between.
- Not necessarily the best approach at pathing, as humans are not optimised pathing machines. A Graph Neural Network (GNN) could be a more solid approach in the long term since we could train agents to more accurately make decisions based on pathing limitations and store congestion.
- One caveat on "target locations" above: for a shopping-list item, what gets fed into `findNearestNavNodeId`/`findShortestPath` is not always the fixture's true `approachPoint`. See Cognitive Mapping & Spatial Uncertainty immediately below — Dijkstra itself is unchanged, but for most goals what it's asked to route to is now a belief, not the ground truth.

### Cognitive Mapping & Spatial Uncertainty

Dijkstra routing to a fixture's exact `approachPoint` implies an agent has perfect global knowledge of the store — it always knows precisely where "aisle 3" is the instant it's assigned as a goal. Real shoppers don't work like that. They know roughly where "the aisle with X" is, wander toward the general area, and only lock on once they're close enough to read the aisle signage. `src/lib/cognitiveMap.ts` models that gap as a per-fixture Gaussian belief that the agent routes to instead of the ground truth, refining it — and its route — as it gets a clearer look:

$$ \large \text{belief} \sim \mathcal{N}(\boldsymbol{\mu}\_{\text{belief}},\ \boldsymbol{\Sigma}\_{\text{belief}}) $$

The implementation collapses $\boldsymbol{\Sigma}\_{\text{belief}}$ to a single scalar variance (isotropic circular uncertainty) rather than a full 2×2 covariance matrix — a deliberate simplification, reasonable on a flat, open-plan store floor where there's no structural reason to be more uncertain along one axis than the other.

**1. Seeding the belief.** `persona.storeFamiliarity` (0..1, see Personas above) sets how wide an agent's first guess is, interpolated between a floor (even a regular isn't pixel-perfect) and a ceiling (enough to plausibly send a stranger toward the wrong aisle, not across the whole store):

$$ \large \sigma\_{\text{belief}}^{(0)} = \text{lerp}\big(\sigma\_{\max},\ \sigma\_{\min},\ \text{familiarity}\big) $$

The initial position is the true `approachPoint` plus a 2D Gaussian offset sampled at that $\sigma$. That sample has to be reproducible — same agent, same fixture, same run — rather than drawn from `Math.random()`, both for debuggability and because belief creation happens lazily on the same render-time path as the rest of an agent's initial state, where React's purity rules forbid `Math.random()` outright. So the "randomness" is a deterministic hash seeded off `agentId:fixtureId`, fed through a small PRNG and a Box-Muller transform:

```Typescript
function sampleGaussianOffset2D(seed: string, sigma: number): THREE.Vector3 {
  const rng = mulberry32(hashSeed(seed)); // deterministic PRNG, not Math.random
  const u1 = Math.max(rng(), 1e-6);
  const u2 = rng();
  const mag = Math.sqrt(-2 * Math.log(u1)) * sigma; // Box-Muller
  const angle = u2 * Math.PI * 2;
  return new THREE.Vector3(mag * Math.cos(angle), 0, mag * Math.sin(angle));
}

export function createInitialBelief(agentId: string, fixture: FixtureData, persona: Persona): MentalMapBelief {
  const variance = THREE.MathUtils.lerp(
    BELIEF_VARIANCE_CEILING,
    BELIEF_VARIANCE_FLOOR,
    THREE.MathUtils.clamp(persona.storeFamiliarity, 0, 1),
  );
  const offset = sampleGaussianOffset2D(`${agentId}:${fixture.id}:belief`, variance);
  return {
    fixtureId: fixture.id,
    estimatedPos: fixture.approachPoint.clone().add(offset),
    variance,
  };
}
```

**2. Correcting the belief.** Spotting a fixture's signage feeds a Kalman-style update: the belief is pulled toward the observed position by a gain $K$ that weighs how uncertain the belief already was against how trustworthy this particular sighting is, and its variance shrinks by the same factor:

$$ \large K = \frac{\sigma\_{\text{belief}}^2}{\sigma\_{\text{belief}}^2 + \sigma\_{\text{sensor}}^2} \qquad\qquad \boldsymbol{\mu}\_{\text{new}} = \boldsymbol{\mu} + K(\vec{x}\_{\text{sign}} - \boldsymbol{\mu}) \qquad\qquad \sigma\_{\text{new}}^2 = (1-K)\,\sigma\_{\text{belief}}^2 $$

$\sigma\_{\text{sensor}}$ stands in for how much to trust the sighting itself — a distant, oblique glimpse should barely move the belief, while a close, square-on one should all but confirm the true position outright:

$$ \large \sigma\_{\text{sensor}} = \max\big(0.1,\ d\_{\text{sight}} \cdot (1 - \text{clarity})\big) $$

```Typescript
export function updateTargetBelief(
  belief: MentalMapBelief,
  observedPos: THREE.Vector3,
  sightDistance: number,
  visualClarity: number,
): MentalMapBelief {
  const sensorNoise = Math.max(0.1, sightDistance * (1 - visualClarity));
  const kalmanGain = belief.variance / (belief.variance + sensorNoise);

  const estimatedPos = belief.estimatedPos.clone().lerp(observedPos, kalmanGain);
  const variance = Math.max(BELIEF_VARIANCE_FLOOR, (1 - kalmanGain) * belief.variance);

  // A textbook Kalman filter's variance only ever asymptotically approaches
  // zero. Once it's collapsed to the floor here, treat the sighting as exact
  // instead — at that distance the agent can clearly read the sign.
  const converged = variance <= BELIEF_VARIANCE_FLOOR;
  return {
    fixtureId: belief.fixtureId,
    estimatedPos: converged ? observedPos.clone() : estimatedPos,
    variance,
  };
}
```

**3. The sighting gate.** A correction only fires when the current goal fixture is within signage range, inside the agent's forward cone, and not blocked by a shelf — reusing the same FOV/line-of-sight primitives as Perception & Dynamic Decision Engine below, but against a wider range constant (`SIGNAGE_SIGHT_RANGE = 10`, versus 6 for spotting another person), since store signage is built to be legible from further away than a face is recognisable:

$$ \large \text{clarity} = \text{clamp}\left(1 - \frac{d}{d\_{\max}},\ 0.1,\ 1\right) $$

where $d\_{\max}$ is `SIGNAGE_SIGHT_RANGE`.

```Typescript
const belief = s.beliefs.get(goalFixture.id);
if (belief && belief.variance > BELIEF_VARIANCE_FLOOR) {
  const dist = s.pos.distanceTo(goalFixture.position);
  const angle = s._forward.angleTo(toGoalFixture);

  if (dist <= SIGNAGE_SIGHT_RANGE && angle <= AGENT_VISION_FOV_HALF_ANGLE && hasLineOfSight(s.pos, goalFixture.position)) {
    const visualClarity = THREE.MathUtils.clamp(1 - dist / SIGNAGE_SIGHT_RANGE, 0.1, 1);
    const updated = updateTargetBelief(belief, goalFixture.approachPoint, dist, visualClarity);
    s.beliefs.set(goalFixture.id, updated);

    // Only worth a Dijkstra re-run when the correction points somewhere new
    // (a different nearest nav node) or the belief just converged — a
    // refinement landing on the same node isn't worth a replan.
    if (nearestNode(belief.estimatedPos) !== nearestNode(updated.estimatedPos) || updated.variance === BELIEF_VARIANCE_FLOOR) {
      s.routeQueue = smoothPath([s.pos, ...planRoute(s.pos, { ...goalFixture, approachPoint: updated.estimatedPos })]);
    }
  }
}
```

Once `belief.variance` reads exactly `BELIEF_VARIANCE_FLOOR`, this whole block is skipped on future ticks for that fixture — the guard on the outer `if` doubles as the "agent has fully identified this fixture" signal, so a converged belief costs nothing beyond one Map lookup per tick.

**4. Routing to the belief, not the truth.** The believed position is spliced into the existing pathfinding pipeline completely unchanged — `planRoute` and `findShortestPath` have no idea whether the `FixtureData` they were handed is real or a shallow clone with a swapped `approachPoint`:

```Typescript
function believedApproach(s: AgentRuntimeState, fixture: FixtureData, persona: Persona, agentId: string): FixtureData {
  let belief = s.beliefs.get(fixture.id);
  if (!belief) {
    belief = createInitialBelief(agentId, fixture, persona);
    s.beliefs.set(fixture.id, belief);
  }
  return { ...fixture, approachPoint: belief.estimatedPos };
}
```

Checkout and promo fixtures are deliberately excluded — checkout is a landmark every shopper knows regardless of how well they know the rest of the layout, and a promo diversion is only ever triggered once the agent has already visually spotted the promo table (see the impulse-utility check below), so there's nothing left uncertain about its position by the time a route to it gets planned.

**Persona-level familiarity:**

| Persona        | `storeFamiliarity` | Reads as                                                                      |
| -------------- | ------------------ | ----------------------------------------------------------------------------- |
| FOCUSED        | 0.85               | Regular, beelines — first guess is already close                              |
| ELDERLY        | 0.75               | Longtime creature of habit                                                    |
| CASUAL         | 0.55               | Shops here sometimes, roughly recalls the layout                              |
| BARGAIN_HUNTER | 0.35               | Chases deals across different stores, this one's layout isn't fixed in memory |

The emergent effect: a BARGAIN_HUNTER can plausibly beeline for the wrong aisle first, wander, and visibly correct once close enough to read the signage — a FOCUSED shopper's belief starts close enough to the truth that the correction is barely noticeable. Both are watchable live via the "Path confidence %" line on each agent's debug card, which reads out `belief.variance` normalised between the floor and ceiling.

### Kinematics & Spatial Avoidance

Two independent layers combine to produce an agent's final position each frame: a **macro pathing layer** (Dijkstra + waypoints, above) that decides _where_ an agent is trying to go, and a **local steering layer** that decides _how_ it actually gets there while sharing the floor with other shoppers and the shelving. The steering layer is where all collision handling lives, and — as of this revision — it's a proper force/acceleration model rather than a positional nudge: every function below outputs an acceleration in m/s², which gets integrated into velocity and then position, not a position delta applied directly.

The local-steering functions live in their own module, `src/lib/socialForce.ts`, decoupled from the agent component so they operate on plain kinematic data (`AgentKinematics { position, velocity, radius }`) rather than reaching into React refs or Three.js scene state.

- **Shared Spatial Tracker:** Agents publish their live kinematics — not just position — to a shared `Map<string, AgentKinematics>` (`useAgentTracker`), holding the object by reference so every agent reads its neighbours' current-frame values with zero copying and no React re-renders. Publishing velocity alongside position is a hard requirement of the model below: collision urgency is judged by _time to collision_, not distance, and that can't be derived from position alone.

- **Delta-Time Frame Independence:** Rotation smoothing still scales a per-frame-at-60fps alpha to whatever the real frame delta is:

$$ \large \alpha\_{\text{frame}} = 1 - (1 - \alpha\_{\text{base}})^{\Delta t \cdot 60} $$

```Typescript
// Converts a "per-frame at 60fps" smoothing factor into a delta-time-correct
// one, so turning feels identical regardless of actual frame rate.
function frameLerpAlpha(perFrameAlpha: number, dt: number): number {
	return 1 - Math.pow(1 - perFrameAlpha, dt * FRAME_RATE_BASELINE);
}

// Rotation only — velocity is no longer smoothed this way (see below).
group.rotation.y += angleDelta * frameLerpAlpha(0.15, dt);
```

Velocity itself no longer goes through this trick. It used to be a `lerp` toward a target vector with a fixed per-frame alpha — a smoothing hack standing in for real motion. It's now a genuine semi-implicit Euler integration of acceleration in real units (m/s²), which is dt-correct by construction and needs no separate frame-rate compensation:

```Typescript
s.vel.addScaledVector(accel, dt); // integrate acceleration into velocity
s.pos.addScaledVector(s.vel, dt); // then integrate velocity into position
```

#### Power-Law Anticipatory Collision Avoidance

From Karamouzas et al.'s power-law model for pedestrian interaction — is to drive the force from **time-to-collision** ($\tau$) instead of distance. Two people walking in parallel have $\tau = \infty$ and therefore feel zero force, however close they actually are. A path that crosses three seconds out produces an early, gentle steering adjustment well before the agents are anywhere near each other — anticipation instead of last-moment shoving.

**1. Time-to-Collision.** For agent $i$ at $\vec{r}\_i$ moving at $\vec{v}\_i$, against agent $j$ at $\vec{r}\_j$ moving at $\vec{v}\_j$, with combined radius $R = r\_i + r\_j$:

$$ \large \vec{r}\_{ij} = \vec{r}\_i - \vec{r}\_j \qquad\qquad \vec{v}\_{ij} = \vec{v}\_i - \vec{v}\_j $$

Assuming both hold their current velocity, separation at time $t$ is $\lVert \vec{r}\_{ij} + t\vec{v}\_{ij} \rVert$. Setting that equal to $R$ gives a quadratic $at^2 + bt + c = 0$:

$$ \large a = \vec{v}\_{ij}\cdot\vec{v}\_{ij} \qquad\qquad b = 2(\vec{r}\_{ij}\cdot\vec{v}\_{ij}) \qquad\qquad c = \vec{r}\_{ij}\cdot\vec{r}\_{ij} - R^2 $$

$$ \large \tau\_{ij} = \frac{-b - \sqrt{b^2 - 4ac}}{2a} $$

Two edge cases fall straight out of the algebra: if $c \le 0$ the pair already overlaps, so $\tau\_{ij} = 0$; if $b \ge 0$ or the discriminant is negative, the pair is diverging or will pass wider than $R$, so $\tau\_{ij} = \infty$ and no force applies.

```Typescript
function computeTimeToCollision(rij: THREE.Vector3, vij: THREE.Vector3, R: number) {
  const c = rij.dot(rij) - R * R;
  const a = vij.dot(vij);
  const b = rij.dot(vij); // half of the `b` above — carried through to the -b/a root below

  if (c <= 0) return { tau: 0, d: Math.sqrt(Math.max(b * b - a * c, EPS)) };
  if (a < EPS || b >= 0) return { tau: Infinity, d: 0 }; // separating, or parallel

  const disc = b * b - a * c;
  if (disc <= 0) return { tau: Infinity, d: 0 }; // closest approach still misses

  const d = Math.sqrt(disc);
  return { tau: (-b - d) / a, d };
}
```

**2. Interaction Energy & Force.** Energy follows a power law in $\tau$, decaying beyond a time horizon $\tau_0$ that nobody bothers planning past:

$$ \large E(\tau\_{ij}) = \frac{k}{\tau\_{ij}^{\gamma}}\, e^{-\tau\_{ij}/\tau_0} $$

$k$ is a repulsion-strength constant, $\gamma$ is the power-law exponent (empirical fits to human movement sit around $1.5$–$2.0$), and $\tau_0$ is the planning horizon (a few seconds). The steering force is $-\nabla E$ with respect to the agent's own position; differentiating and applying the chain rule through $\tau_{ij}$ gives:

$$ \large \vec{F}\_{ij} = \left[\frac{k}{\tau\_{ij}^{\gamma+1}}\, e^{-\tau\_{ij}/\tau\_0}\left(\gamma + \frac{\tau\_{ij}}{\tau\_0}\right)\right] \cdot \frac{\vec{r}\_{ij} + \tau\_{ij}\vec{v}\_{ij}}{\sqrt{b^2-4ac}} $$

The bracketed term is the energy gradient's magnitude; the fraction is the direction of steepest increase in $\tau$ — pointing away from where the two agents would actually _touch_ at the moment of closest approach, not just away from where the other agent currently stands. That distinction is what produces anticipatory sidestepping instead of reactive shoving:

```Typescript
const energyGradient =
  k * Math.pow(tau, -gamma) * Math.exp(-tau / tau0) * (gamma / tau + 1 / tau0);

// grad(tau) w.r.t. this agent's position — points away from the projected
// point of contact, not away from the other agent's current position.
dir.copy(rij).addScaledVector(vij, tau).setY(0).normalize();

let magnitude = (energyGradient * gradLen) / Math.max(d, 1e-3);
magnitude = Math.min(magnitude, maxPairForce); // backstop for near-grazes, d -> 0
```

**3. Anisotropic Vision Weighting.** People don't react to what's behind them. The force is scaled by how far inside the agent's forward cone the interaction sits, with a floor so peripheral/rear threats are never fully ignored:

$$ \large \cos(\phi\_{ij}) = \hat{v}\_i \cdot \frac{-\vec{r}\_{ij}}{\lVert\vec{r}\_{ij}\rVert} \qquad\qquad w\_{ij} = \lambda + (1-\lambda)\,\frac{1+\cos(\phi\_{ij})}{2} $$

With $\lambda \approx 0.15$: something dead ahead gets full weight, something directly behind still registers at 15%. This is a separate, continuous weighting from the discrete FOV/LOS gate the decision engine uses (`computeVisibleAgents`, under Perception below) to decide what an agent consciously _notices_ for macro decisions — steering reacts to anything inside the $\tau$ horizon regardless of that cone, just weighted down sharply outside it.

**4. Head-on symmetry breaking.** A perfectly head-on encounter produces a force pointing straight back down the agent's own heading — pure braking, with no lateral component to actually get past. Each agent carries a fixed left/right passing preference (`sideBiasFromId`, hashed from its id so it's stable run to run) that nudges the force direction laterally whenever it aligns too closely with $-\hat{v}\_i$, breaking the deadlock the same way two people in a corridor default to passing on consistent sides.

**5. Static fixtures — the same law, one-sided.** Shelves and the checkout counter are treated as zero-velocity neighbours: each contributes its nearest AABB surface point as a contact, run through the identical $\tau$/force pipeline above. This gives the same anticipatory behaviour for free — walking parallel to a shelf face yields $\tau = \infty$ (no force), while angling into one ramps up smoothly as the intercept time shortens. The fixture an agent is actively walking toward is excluded from this pass (`skipBox`), otherwise the model would repel the agent from its own destination and stall it just outside `ARRIVAL_RADIUS`.

```Typescript
export function computeAgentInteractionForce(selfId, self, heading, sideBias, agents, out) {
  out.set(0, 0, 0);
  agents.forEach((other, otherId) => {
    if (otherId === selfId) return;
    // ...time-to-collision, energy gradient, vision weighting, symmetry break — all above
  });
  return out;
}

export function computeObstacleForce(self, heading, sideBias, boxes, skipBox, out) {
  // Same accumulatePairForce pipeline, run against each box's nearest surface point.
}
```

**6. Hard contact backstop.** The power law is anticipatory, not a hard constraint — it can be overwhelmed at high simulation speeds or in a genuine crush. Two cheap positional-correction passes run every frame, after integration, as a floor beneath the force model: `resolveAgentOverlap` pushes an agent half the penetration depth out of any neighbour it's still touching, and `resolveObstaclePenetration` does the same against fixture AABBs (ignoring the Y axis, so an agent is shoved sideways out of a shelf rather than popping up on top of it).

**Locomotion integration.** Goal-seeking, agent repulsion, and obstacle repulsion sum into one acceleration, clamped, then integrated:

$$ \large \vec{a} = \frac{\vec{v}\_{\text{pref}} - \vec{v}}{\tau\_{\text{relax}}} \;+\; \sum\_{j}\vec{F}\_{ij} \;+\; \sum\_{\text{fixtures}}\vec{F}\_{i,\text{fixture}} $$

```Typescript
seekDir.subVectors(target, pos).setY(0).normalize().multiplyScalar(persona.speed);
accel.subVectors(seekDir, vel).divideScalar(RELAXATION_TIME); // goal term

computeAgentInteractionForce(id, kin, forward, sideBias, agents, agentForce);
computeObstacleForce(kin, forward, sideBias, colliderBoxes, goalBox, obstacleForce);

accel.add(agentForce).add(obstacleForce).clampLength(0, MAX_ACCELERATION);
vel.addScaledVector(accel, dt).clampLength(0, persona.speed * MAX_SPEED_MULTIPLIER);
pos.addScaledVector(vel, dt);
```

The first term is a standard social-force relaxation toward the preferred velocity: the agent "wants" to move at `persona.speed` toward the next waypoint, and closes the gap between current and preferred velocity over `RELAXATION_TIME` (~0.45s — the typical relaxation time used for walking pedestrians in the social-force literature).

### Perception & Dynamic Decision Engine

Agents have a concept of only seeing what is in front of them, influencing their decision making process. Decision loops execute on a staggered variable tick ($\sim 200\text{ ms}$) rather than per frame to maintain runtime performance:

- **Field of View (FOV):** Evaluates dot-product angles between agent forward vectors and target vectors ($\theta \le 60^{\circ}$).
- **Raycast Line of Sight (LOS):** Ray-box intersection tests against bounding boxes (`SIGHT_BLOCKER_BOXES` — full-height shelving and promo stacks; distinct from `COLLIDER_BOXES`, which is every fixture an agent can physically walk into, including the shorter checkout counter that you can see over but not through) verify that physical barriers do not block sightlines to target fixtures.
- **Impulse Utility Calculation:** The current impulse buy calculation is very trivial:

$$ \large \text{Utility} = \text{Attractiveness} \times \text{ImpulseWeight} \times \text{DistanceFactor} \times \text{PatienceFactor} $$

An impulse divert triggers when this score crosses the baseline threshold ($0.22$). The problem with this utility equation is that a shopper with an empty wallet is just as likely to divert as someone who's just been paid.

**An improved idea:** In an improved system we should apply an `AffordabilityFactor` parameter folded in:

$$ \large \text{Utility} = \text{Attractiveness} \times \text{ImpulseWeight} \times \text{DistanceFactor} \times \text{PatienceFactor} \times \text{AffordabilityFactor} $$

Where

$$ \large \text{AffordabilityFactor} = \mathop{clamp}\left(1 - \frac{\text{Price}}{\text{RemainingBudget}}\right) $$

So a £2 item barely dents a £40 budget (factor ≈0.95, basically unchanged), but something that would eat most of what's left gets suppressed hard, and anything the agent flat-out can't afford (factor ≤0) never triggers regardless of how attractive it is. We could go a step further and make the affordability curve persona-specific (a price-sensitive persona gets a steeper penalty per dollar spent) but the clamp above is the minimum viable version.

The code for this idea might look something like this:

```Typescript
// --- New: per-agent budget state (add to AgentRuntimeState) ---
interface AgentRuntimeState {
  // ...existing fields
  budgetRemaining: number; // seeded from persona or a fixed starting budget
}

// --- New: price on fixtures (add to FixtureData / constants/store) ---
interface FixtureData {
  // ...existing fields
  price: number; // cost of the item at this fixture
}

// --- Affordability factor: suppresses impulse buys the agent can't justify ---
function computeAffordabilityFactor(price: number, budgetRemaining: number): number {
  if (budgetRemaining <= 0) return 0;
  return THREE.MathUtils.clamp(1 - price / budgetRemaining, 0, 1);
}

// --- Inside runDecisionTick, extending the existing utility score ---
const affordabilityFactor = computeAffordabilityFactor(promo.price, s.budgetRemaining);

const impulseScore =
  promo.attractiveness *
  persona.impulseWeight *
  distanceFactor *
  patienceFactor *
  affordabilityFactor; // The improved idea

if (impulseScore > IMPULSE_THRESHOLD) {
  s.macroState = "IMPULSE_DIVERT";
  s.routeQueue = planRoute(s.pos, promo);
}

// --- On a successful pickup (in handleArrival or advanceAfterBrowsing) ---
function deductPurchase(s: AgentRuntimeState, fixture: FixtureData) {
  s.budgetRemaining = Math.max(0, s.budgetRemaining - fixture.price);
}
```

**More ideas that would improve simulation quality:**

- **Novelty decay:** repeated exposure to the same promo should matter. Otherwise an agent walking past the same endcap five times treats it as equally exciting each time.

$$ \large \text{Attractiveness}_{\text{eff}} = \text{Attractiveness}_{\text{base}} \cdot e^{-\lambda \cdot \text{exposureCount}} $$

The code might look something like:

```typescript
interface FixtureExposure {
  exposureCount: number; // increments each time this agent enters FOV+LOS of the fixture
}

function computeNoveltyDecay(exposureCount: number, lambda = 0.35): number {
  return Math.exp(-lambda * exposureCount);
}

// inside runDecisionTick, alongside affordabilityFactor
const noveltyFactor = computeNoveltyDecay(s.exposureMap.get(promo.id) ?? 0);
```

- **Social proof (queue/crowd attraction or avoidance)** — a fixture with other agents already browsing it should read as more (or less, per persona) attractive. This gives us emergent clustering/crowd behaviour for free instead of needing a separate crowd-simulation pass.

$$ \large \text{Utility}' = \text{Utility} \times \left(1 + \kappa \cdot \ln\left(1 + N\_{\text{nearby}}\right)\right) $$

where $\kappa > 0$ for crowd-driven personas (CASUAL) and $\kappa < 0$ for crowd-averse ones (ELDERLY).

The code for this might look something like:

```Typescript
// --- Persona extension: conformity direction/strength ---
interface PersonaTraits {
  // ...existing fields (speed, patienceDecay, impulseWeight)
  socialProofWeight: number; // κ. Positive = drawn to crowds, negative = avoids them
}

// e.g. CASUAL: +0.35 (conformity-driven, drawn to a crowd around a promo)
// FOCUSED:      +0.05 (barely notices)
// ELDERLY:      -0.25 (crowd-averse, prefers quieter fixtures)

// --- Counts other agents within a radius of a target position, ---
// --- excluding the querying agent itself ---
function countNearbyAgents(
  targetPos: THREE.Vector3,
  selfId: string,
  agentTracker: Map<string, THREE.Vector3>,
  radius = 2.5
): number {
  const radiusSq = radius * radius;
  let count = 0;

  for (const [id, pos] of agentTracker) {
    if (id === selfId) continue;
    // squared distance check, consistent with findNearestNavNodeId's approach
    if (targetPos.distanceToSquared(pos) <= radiusSq) {
      count++;
    }
  }
  return count;
}

// --- Social proof factor, applied multiplicatively like the other terms ---
function computeSocialProofFactor(nearbyCount: number, kappa: number): number {
  return 1 + kappa * Math.log(1 + nearbyCount);
}

// --- Inside runDecisionTick, extending the utility score further ---
const nearbyCount = countNearbyAgents(promo.position, s.id, agentTracker, PROMO_PROXIMITY_RADIUS);
const socialProofFactor = computeSocialProofFactor(nearbyCount, persona.socialProofWeight);

const impulseScore =
  promo.attractiveness *
  persona.impulseWeight *
  distanceFactor *
  patienceFactor *
  affordabilityFactor *
  noveltyFactor *
  socialProofFactor;

if (impulseScore > IMPULSE_THRESHOLD) {
  s.macroState = "IMPULSE_DIVERT";
  s.routeQueue = planRoute(s.pos, promo);
}
```

With those extra additions the utility score would look something like:

$$ \large \text{Utility} = \text{Attractiveness} \times \text{ImpulseWeight} \times \text{DistanceFactor} \times \text{PatienceFactor} \times \text{AffordabilityFactor} \times \text{NoveltyFactor} \times \text{SocialProofFactor} $$

And could be infinitely expanded with more factors for more realistic simulation.

## Performance Optimisations

1. **Zero-Allocation Scratch Objects:** Vector and Ray objects (`_scratchDir`, `_scratchHit`, `_scratchRay`, `_seekDir`, `_forward`, `_accel`, `_agentForce`, `_obstacleForce` in `RealisticAgent.tsx`; `_rij`, `_vij`, `_dir`, `_anchorA`/`_anchorB`, `_forceA`/`_forceB`, `_push` in `socialForce.ts`) are initialised once at module scope, outside the render loops, to eliminate Garbage Collection (GC) overhead. The power-law model runs this arithmetic against every neighbour and every fixture, every frame, per agent — allocation-free is a requirement, not a nicety.
2. **Bypassing React State for High-Frequency Data:** Real-time agent metadata (patience, macro state, position) directly mutates DOM element innerHTML (`infoRef`) during `useFrame` passes, bypassing React’s reconciler and virtual DOM overhead.
3. **Ref-Based Global Simulation Speed:** Controls like pause and sim speed pass via mutable `simSpeedRef` references, preventing full React tree re-renders during speed parameter adjustments.

## Potential Future Enhancements

### 1. Dynamic List Sorting (Proximity Heuristics)

- **Current State:** Agents iterate through `shoppingList` arrays sequentially (`shoppingList[0]`).
- **Potential Upgrade:** Replace strict sequential execution with dynamic traveling-salesperson/nearest-neighbor heuristics. At the completion of a dwell cycle, agents evaluate graph distances across all unvisited entries in `shoppingList`, selecting the path with the lowest movement cost:

$$ \large N^\* = \arg\min*{i \in L} \text{Cost}(\text{Pos}*{\text{current}}, \text{Pos}\_i) $$

### 2. Visual Search & Scanning Phase

- **Current State:** Arriving within `ARRIVAL_RADIUS` immediately flips macro state to `BROWSE_FIXTURE` and starts `dwellTimer`.
- **Potential Upgrade:** Introduce a distinct `SEARCHING` macro state between transit and dwell states. Upon reaching the approach point, the agent halts movement and executes small sinusoidal side-to-side head rotations (sweeping pitch/yaw constraints) to simulate shelf/brand selection before initiating product interaction.

### 3. Congestion-Driven Patience Decay

- **Current State:** Patience decays linearly over time as a function of `persona.patienceDecay`.
- **Potential Upgrade:** Scale patience loss dynamically based on density and velocity restrictions. Multiply decay factors by local crowding metrics ($C$) and movement penalties:

$$ \large \Delta \text{Patience} = \text{PatienceDecay} \times \left(1 + \beta \cdot C + \gamma \cdot \max\left(0, 1 - \frac{v*{\text{current}}}{v*{\text{target}}}\right)\right) \Delta t $$

### 4. Hybrid Machine Learning / RL Integration

There's some directions that could be taken to enhance the current heuristic approach, but are out of scope for any new ideas currently. Our state machine setup provides an ideal foundation for hybrid ML models:

- **Reinforcement Learning (RL) Policy Superimposition:** The macro state machine can serve as an action mask / safety wrapper over a Deep Q-Network (DQN) or Proximal Policy Optimisation (PPO) agent. The neural network dictates high-level actions (e.g., skip item, abandon basket, inspect shelf), while kinematic boundaries prevent impossible transitions.
- **Imitation Learning from Real Foot-Traffic Data:** Macro transition probabilities currently driven by heuristic weights (such as `impulseWeight`) can be parameterised and fitted against real-world store tracking data (e.g., video analytics or Bluetooth beacons) using Inverse Reinforcement Learning (IRL).
- **Predictive Congestion Avoidance:** Replace deterministic Dijkstra pathfinding with a graph neural network (GNN) trained to predict high-density bottlenecks across time horizons, routing agents away from predicted congestion.

## Analytics layer

The analytics layer is really the place I see us extracting the most value out of the project.

- **Event Log:** A shared array of `{ agentId, timestamp, type, payload }` events pushed by agents as things happen (position samples, state transitions, purchases). Can include decisions made at both macro and micro levels. These can be passed into ML models to gain even better insights.
- **Heatmaps:** There are two types that I think would be useful, traffic and dwell. Traffic to show where agents pass through, and dwell to show where agents linger.
- **Behavioural Metrics**:
  - **Conversion funnel** Shows the approach → browse → purchase counts.
  - **Impluse diversion rate** % of `SEARCH_ITEM` ticks that flip to `IMPULSE_DIVERT`, broken down by persona
  - - **Patience-at-checkout / abandonment rate** — % of agents that hit `beginForcedCheckout` vs. completed their list.
  - **Basket value per persona** — `startingBudget - budgetRemaining` at checkout, compared across personas.
  - **Promo exposure vs. conversion** — "sighted" events (FOV + line-of-sight true) vs. actual visits to the promo table — a real impression-to-conversion metric.
- **Visualization**
  - **Trajectory replay ("spaghetti diagram")** — full per-agent path logged and rendered as a colored line after a run, useful for spotting bad pathing or checkout clustering.
