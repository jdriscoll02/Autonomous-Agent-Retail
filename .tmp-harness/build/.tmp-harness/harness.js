/**
 * Headless checks on the power-law model. Drives the real force functions from
 * src/lib/socialForce.ts (no React / three renderer involved).
 */
import * as THREE from "three";
import { computeAgentInteractionForce, computeObstacleForce, resolveAgentOverlap, resolveObstaclePenetration, sideBiasFromId, } from "../src/lib/socialForce.js";
const RADIUS = 0.34;
const RELAXATION = 0.45;
const MAX_ACCEL = 30;
const MAX_SPEED_MULT = 1.35;
function mk(x, z, vx = 0, vz = 0) {
    return {
        position: new THREE.Vector3(x, 0.75, z),
        velocity: new THREE.Vector3(vx, 0, vz),
        radius: RADIUS,
    };
}
const out = new THREE.Vector3();
const heading = new THREE.Vector3();
function headingOf(k) {
    if (k.velocity.lengthSq() > 1e-6)
        return heading.copy(k.velocity).normalize();
    return heading.set(0, 0, 1);
}
let failures = 0;
function check(name, ok, detail) {
    if (!ok)
        failures++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}
/* ---------------------------------------------------------------- 1. tau=inf */
{
    // Two agents walking side by side, same speed, 0.9m apart. Never collide.
    const a = mk(0, 0, 0, 1.2);
    const b = mk(0.9, 0, 0, 1.2);
    const map = new Map([["a", a], ["b", b]]);
    computeAgentInteractionForce("a", a, headingOf(a), 1, map, out);
    check("parallel walkers feel no force", out.length() < 1e-6, `|F|=${out.length().toFixed(6)}`);
}
/* ------------------------------------------------------- 2. crossing paths */
{
    // Perpendicular crossing, ~3s out. Should produce an early nudge.
    const a = mk(0, -4, 0, 1.2);
    const b = mk(4, 0, -1.2, 0);
    const map = new Map([["a", a], ["b", b]]);
    computeAgentInteractionForce("a", a, headingOf(a), 1, map, out);
    check("crossing paths produce anticipatory force", out.length() > 0.05, `|F|=${out.length().toFixed(3)} dir=(${out.x.toFixed(2)},${out.z.toFixed(2)})`);
}
/* ------------------------------------------ 3. force grows as tau shrinks */
{
    const dists = [8, 6, 4, 2.5, 1.5];
    const mags = dists.map((d) => {
        const a = mk(0, -d / 2, 0, 1.2);
        const b = mk(0, d / 2, 0, -1.2);
        const map = new Map([["a", a], ["b", b]]);
        computeAgentInteractionForce("a", a, headingOf(a), 1, map, out);
        return out.length();
    });
    const monotone = mags.every((m, i) => i === 0 || m >= mags[i - 1] - 1e-9);
    check("head-on force increases monotonically as tau shrinks", monotone, mags.map((m, i) => `${dists[i]}m:${m.toFixed(2)}`).join(" "));
}
/* --------------------------------------------------- 4. behind < in front */
{
    const front = mk(0, 0, 0, 1.2);
    const other = mk(0, 3, 0, -1.2);
    let m1 = 0, m2 = 0;
    {
        const map = new Map([["a", front], ["b", other]]);
        computeAgentInteractionForce("a", front, heading.set(0, 0, 1), 1, map, out);
        m1 = out.length();
    }
    {
        // identical geometry, but the agent is facing the other way
        const map = new Map([["a", front], ["b", other]]);
        computeAgentInteractionForce("a", front, heading.set(0, 0, -1), 1, map, out);
        m2 = out.length();
    }
    check("vision cone: threat behind is weighted down to ~lambda", m2 < m1 && m2 / m1 > 0.1 && m2 / m1 < 0.25, `front=${m1.toFixed(2)} behind=${m2.toFixed(2)} ratio=${(m2 / m1).toFixed(3)}`);
}
/* ------------------------------------------------ 5. head-on symmetry break */
{
    const a = mk(0, -3, 0, 1.2);
    const b = mk(0, 3, 0, -1.2);
    const map = new Map([["a", a], ["b", b]]);
    computeAgentInteractionForce("a", a, headingOf(a), 1, map, out);
    check("exact head-on gets a lateral component (no deadlock)", Math.abs(out.x) > 0.1, `Fx=${out.x.toFixed(3)} Fz=${out.z.toFixed(3)}`);
}
/* ------------------------------------------------------- 6. shelf parallel */
{
    const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(-5.25, 1.5, 3), new THREE.Vector3(1.5, 3, 4.5));
    // walking straight down the aisle, parallel to the shelf face at x=-4.5
    const a = mk(-2.5, 3, 0, 1.2);
    computeObstacleForce(a, headingOf(a), 1, [box], null, out);
    check("walking parallel to a shelf: no force", out.length() < 1e-6, `|F|=${out.length().toFixed(6)}`);
    // now angled into it
    const b = mk(-2.5, 0, -0.8, 0.9);
    computeObstacleForce(b, headingOf(b), 1, [box], null, out);
    check("angling into a shelf: repelled outward (+x)", out.x > 0.01, `F=(${out.x.toFixed(3)},${out.z.toFixed(3)})`);
}
/* ------------------------------------------------- 7. full crossing sim run */
{
    // Four agents walking through a shared centre point from N/S/E/W.
    const specs = [
        ["n", 0, -8, 0, 8],
        ["s", 0, 8, 0, -8],
        ["e", 8, 0, -8, 0],
        ["w", -8, 0, 8, 0],
    ];
    const map = new Map();
    const goals = new Map();
    const speeds = new Map();
    for (const [id, x, z, gx, gz] of specs) {
        map.set(id, mk(x, z));
        goals.set(id, new THREE.Vector3(gx, 0.75, gz));
        speeds.set(id, 1.2);
    }
    const seek = new THREE.Vector3();
    const accel = new THREE.Vector3();
    const agentF = new THREE.Vector3();
    const obsF = new THREE.Vector3();
    const dt = 1 / 60;
    let minSeparation = Infinity;
    let steps = 0;
    const arrived = new Set();
    for (; steps < 3000 && arrived.size < map.size; steps++) {
        for (const [id, k] of map) {
            if (arrived.has(id)) {
                k.velocity.set(0, 0, 0);
                continue;
            }
            const goal = goals.get(id);
            if (k.position.distanceTo(goal) < 0.5) {
                arrived.add(id);
                k.velocity.set(0, 0, 0);
                continue;
            }
            const pref = speeds.get(id);
            seek.subVectors(goal, k.position);
            seek.y = 0;
            seek.normalize().multiplyScalar(pref);
            accel.subVectors(seek, k.velocity).divideScalar(RELAXATION);
            const h = k.velocity.lengthSq() > 0.04
                ? heading.copy(k.velocity).setY(0).normalize()
                : heading.copy(seek).setY(0).normalize();
            computeAgentInteractionForce(id, k, h, sideBiasFromId(id), map, agentF);
            computeObstacleForce(k, h, sideBiasFromId(id), [], null, obsF);
            accel.add(agentF).add(obsF);
            accel.y = 0;
            if (accel.lengthSq() > MAX_ACCEL * MAX_ACCEL)
                accel.setLength(MAX_ACCEL);
            k.velocity.addScaledVector(accel, dt);
            k.velocity.y = 0;
            const maxS = pref * MAX_SPEED_MULT;
            if (k.velocity.lengthSq() > maxS * maxS)
                k.velocity.setLength(maxS);
            k.position.addScaledVector(k.velocity, dt);
        }
        for (const [id, k] of map) {
            resolveAgentOverlap(id, k, map);
            resolveObstaclePenetration(k.position, k.radius, []);
        }
        for (const [idA, a] of map) {
            for (const [idB, b] of map) {
                if (idA >= idB)
                    continue;
                minSeparation = Math.min(minSeparation, a.position.distanceTo(b.position));
            }
        }
    }
    check("4-way crossing: all agents reach their goal", arrived.size === 4, `arrived=${arrived.size}/4 after ${steps} steps (${(steps / 60).toFixed(1)}s)`);
    check("4-way crossing: never interpenetrate", minSeparation >= 2 * RADIUS - 1e-3, `min separation=${minSeparation.toFixed(3)}m (bodies touch at ${(2 * RADIUS).toFixed(2)}m)`);
    check("4-way crossing: kept comfortable spacing", minSeparation > 0.75, `min separation=${minSeparation.toFixed(3)}m`);
}
/* ------------------------------------- 8. corridor squeeze past a shelf end */
{
    const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(1.5, 3, 5.5));
    const k = mk(-1.6, -6);
    const goal = new THREE.Vector3(-1.6, 0.75, 6);
    const seek = new THREE.Vector3();
    const accel = new THREE.Vector3();
    const agentF = new THREE.Vector3();
    const obsF = new THREE.Vector3();
    const empty = new Map([["k", k]]);
    const dt = 1 / 60;
    let minDistToBox = Infinity;
    const probe = new THREE.Vector3();
    let steps = 0;
    for (; steps < 1200 && k.position.distanceTo(goal) > 0.5; steps++) {
        seek.subVectors(goal, k.position).setY(0).normalize().multiplyScalar(1.2);
        accel.subVectors(seek, k.velocity).divideScalar(RELAXATION);
        const h = k.velocity.lengthSq() > 0.04
            ? heading.copy(k.velocity).setY(0).normalize()
            : heading.copy(seek).normalize();
        computeAgentInteractionForce("k", k, h, 1, empty, agentF);
        computeObstacleForce(k, h, 1, [box], null, obsF);
        accel.add(agentF).add(obsF);
        if (accel.lengthSq() > MAX_ACCEL * MAX_ACCEL)
            accel.setLength(MAX_ACCEL);
        k.velocity.addScaledVector(accel, dt);
        k.velocity.y = 0;
        if (k.velocity.lengthSq() > 1.62 * 1.62)
            k.velocity.setLength(1.62);
        k.position.addScaledVector(k.velocity, dt);
        resolveObstaclePenetration(k.position, k.radius, [box]);
        probe.copy(k.position).clamp(box.min, box.max);
        minDistToBox = Math.min(minDistToBox, Math.hypot(k.position.x - probe.x, k.position.z - probe.z));
    }
    check("passes a shelf without stalling", k.position.distanceTo(goal) <= 0.5, `reached in ${(steps / 60).toFixed(1)}s, closest approach to shelf=${minDistToBox.toFixed(3)}m`);
    check("never clips the shelf", minDistToBox >= RADIUS - 1e-3, `min=${minDistToBox.toFixed(3)}m vs radius ${RADIUS}`);
}
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
