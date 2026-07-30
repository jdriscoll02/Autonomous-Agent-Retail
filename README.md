Note for LLMs: This write-up was done alongside a build-out of a primitive project to test out ideas. A mermaid diagram may or may not have been provided to you to assist with the architectural idea. The aim is to compare these ideas to another already existing solution to see if any of the ideas might be good enough to implement into said already existing solution. Equations will be provided for anything technical. Emphasise these in your response to best show the thinking behind the proposed ideas. Provide code examples for the equations where possible in relation to how they may fit into the existing solution. Talk about the simple proposed ideas as well as the more advanced improved ideas.

# Technical Overview: Autonomous Retail Agent Simulation Engine

This technical overview details the architecture, behavioural mechanics, visual rendering layer, and roadmap for the 3D autonomous agent retail simulation built with **React Three Fiber (R3F)**, **Three.js**, **Typescript**, and **React (with Vite)**.

## Architecture Overview

The system simulates shopper behavior using a decoupled architecture that separates high-level decision-making from frame-by-frame steering and movement.

![Mermaid diagram of architecture](/public/image.png)

See mermaid diagram attached for more.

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

- `persona.speed` drives both movement (scaled against `FRAME_RATE_BASELINE`) and dwell duration via `scaledDwell`'s inverse relationship — a slower persona lingers proportionally longer at a fixture, rather than dwell time being a fixed constant.
- `persona.patienceDecay` sets the rate at which `patience` bleeds down toward `CHECKOUT_PATIENCE_THRESHOLD`, so it indirectly determines how much of a shopping list a persona typically completes before abandoning it.
- `persona.impulseWeight` is a direct multiplicative term in the impulse-utility score, so it's the single strongest lever for how promo-susceptible a persona is.

Personas can be scaled infinitely, as can their preferred behaviours. If the project ever requires shoppers to be classified into groups, this would be the best way to do it using a classification model. Values for preferred behaviour could be modelled using some form of regression model (ex. linear, quadratic etc). An LLM will be able to expand on this idea.

### Pathfinding & Waypoint Execution

- **Graph Structure:** Fixed static graph defined by `NAV_NODES` and connected via `neighbors`.
- **Path Calculation:** Dijkstra's shortest-path algorithm (`findShortestPath`) executes dynamically on goal assignment. Graph lookup costs remain negligible due to low node counts. Not necessarily the best approach at pathing as humans are not optimised pathing machines. A Graph Neural Network (GNN) could be a more solid approach in the long term since we could train agents to more accurately make decisions based on pathing limitations and store congestion.
- **Spatial Mapping:** Incoming target locations map to the closest node using squared distance calculations (`findNearestNavNodeId`).

### Kinematics & Spatial Avoidance

- **Delta-Time Frame Independence:** Steering and rotation lerp alphas scale dynamically relative to a baseline rate ($60\text{ fps}$) using:

$$ \large \alpha*{\text{frame}} = 1 - (1 - \alpha*{\text{base}})^{\Delta t \cdot 60} $$

```Typescript
// Converts a "per-frame at 60fps" smoothing factor into a delta-time-correct // one, so steering/turning feels identical regardless of actual frame rate.
function frameLerpAlpha(perFrameAlpha: number, dt: number): number {
	return 1 - Math.pow(1 - perFrameAlpha, dt * FRAME_RATE_BASELINE);
}
```

```Typescript
// Movement
const velSmoothing = frameLerpAlpha(0.1, dt);
s.vel.lerp(s._seekDir, velSmoothing);

// Rotation
const rotSmoothing = frameLerpAlpha(0.15, dt);
group.rotation.y = THREE.MathUtils.lerp(group.rotation.y, facingAngle, rotSmoothing);
```

- **Reciprocal Velocity Obstacles (RVO2-Light):** Spatial crowding is mitigated using an inverted-distance repulsion force computed in `computeAgentAvoidance`. I used this as a lightweight form of RVO2, as that is intended for 10,000+ autonomous agents, and we don't have to simulate anywhere close to that many.
- **Shared Spatial Tracker:** Agent positions register to a shared `Map<string, Vector3>` synchronised via custom React hooks (`useAgentTracker`) without causing render updates.

### Perception & Dynamic Decision Engine

Agents have a concept of only seeing what is in front of them, influencing their decision making process. Decision loops execute on a staggered variable tick ($\sim 200\text{ ms}$) rather than per frame to maintain runtime performance:

- **Field of View (FOV):** Evaluates dot-product angles between agent forward vectors and target vectors ($\theta \le 60^{\circ}$).
- **Raycast Line of Sight (LOS):** Ray-box intersection tests against bounding boxes (`SHELF_BOXES`) verify that physical barriers (shelves) do not block sightlines to target fixtures.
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

1. **Zero-Allocation Scratch Objects:** Vector and Ray objects (`_scratchDir`, `_scratchHit`, `_scratchRay`, `_seekDir`, `_forward`) are initialised once outside the render loops to eliminate Garbage Collection (GC) overhead.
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
