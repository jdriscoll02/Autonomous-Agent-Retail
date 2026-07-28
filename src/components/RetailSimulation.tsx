import { useRef, useMemo, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, Text } from "@react-three/drei";
import * as THREE from "three";
import { PERSONAS } from "../constants/agents";
import { NAV_NODE_MAP, NAV_NODES, STORE_FIXTURES } from "../constants/store";
import { RealisticAgent } from "./RealisticAgent";
import { SimulationControls } from "./SimulationControls";

/* ============================================================================
 * NAV GRAPH DEBUG OVERLAY
 * Purely visual — draws the graph agents actually path along, so you can see
 * at a glance that routes stay clear of the shelves. Toggle-able from the
 * controls panel.
 * ==========================================================================*/
function NavGraphOverlay() {
  const edges = useMemo(() => {
    const seen = new Set<string>();
    const pairs: [THREE.Vector3, THREE.Vector3][] = [];
    for (const node of NAV_NODES) {
      for (const neighborId of node.neighbors) {
        const key = [node.id, neighborId].sort().join("-");
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([node.position, NAV_NODE_MAP.get(neighborId)!.position]);
      }
    }
    return pairs;
  }, []);

  return (
    <group>
      {edges.map(([a, b], i) => {
        const points = new Float32Array([
          a.x,
          a.y + 0.02,
          a.z,
          b.x,
          b.y + 0.02,
          b.z,
        ]);
        return (
          <line key={i}>
            <bufferGeometry>
              <bufferAttribute
                attach="attributes-position"
                count={2}
                array={points}
                itemSize={3}
              />
            </bufferGeometry>
            <lineBasicMaterial color="#38bdf8" transparent opacity={0.35} />
          </line>
        );
      })}
      {NAV_NODES.map((n) => (
        <mesh key={n.id} position={n.position.toArray()}>
          <sphereGeometry args={[0.15, 8, 8]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.5} />
        </mesh>
      ))}
    </group>
  );
}

/* ============================================================================
 * MAIN SCENE
 * ==========================================================================*/
export default function RetailSimuation() {
  // Global sim-speed control, shared with every agent via ref (see note on
  // SimulationControls above for why this isn't React state).
  const simSpeedRef = useRef(1);
  const [showNavGraph, setShowNavGraph] = useState(false);

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        background: "#0f172a",
        position: "relative",
      }}
    >
      <SimulationControls
        simSpeedRef={simSpeedRef}
        showNavGraph={showNavGraph}
        onToggleNavGraph={() => setShowNavGraph((v) => !v)}
      />

      <Canvas camera={{ position: [0, 18, 14], fov: 45 }}>
        <ambientLight intensity={0.7} />
        <directionalLight position={[10, 20, 15]} intensity={1.2} />
        <OrbitControls maxPolarAngle={Math.PI / 2.1} />

        <gridHelper args={[24, 24, "#475569", "#1e293b"]} />

        {/* Fixtures */}
        {STORE_FIXTURES.map((f) => (
          <group key={f.id} position={f.position}>
            <mesh>
              <boxGeometry args={[f.size.x, f.size.y, f.size.z]} />
              <meshStandardMaterial color={f.color} />
            </mesh>
            <Text
              position={[0, f.size.y / 2 + 0.3, 0]}
              fontSize={0.4}
              color="#ffffff"
            >
              {f.id}
            </Text>
          </group>
        ))}

        {showNavGraph && <NavGraphOverlay />}

        {/* Agents with Shopping Goal Lists */}
        <RealisticAgent
          id="A1"
          persona={PERSONAS.CASUAL}
          startPos={new THREE.Vector3(-8, 0.75, 6)}
          shoppingList={["aisle-3", "aisle-5", "checkout"]}
          simSpeedRef={simSpeedRef}
        />
        <RealisticAgent
          id="A2"
          persona={PERSONAS.FOCUSED}
          startPos={new THREE.Vector3(-8, 0.75, 4)}
          shoppingList={["aisle-1", "checkout"]}
          simSpeedRef={simSpeedRef}
        />
        <RealisticAgent
          id="A3"
          persona={PERSONAS.ELDERLY}
          startPos={new THREE.Vector3(-8, 0.75, 2)}
          shoppingList={["aisle-2", "checkout"]}
          simSpeedRef={simSpeedRef}
        />
        <RealisticAgent
          id="A4"
          persona={PERSONAS.FOCUSED}
          startPos={new THREE.Vector3(-8, 0.75, 2)}
          shoppingList={["aisle-3", "checkout"]}
          simSpeedRef={simSpeedRef}
        />
        <RealisticAgent
          id="A5"
          persona={PERSONAS.ELDERLY}
          startPos={new THREE.Vector3(-8, 0.75, 2)}
          shoppingList={["aisle-5", "checkout"]}
          simSpeedRef={simSpeedRef}
        />
        <RealisticAgent
          id="A6"
          persona={PERSONAS.CASUAL}
          startPos={new THREE.Vector3(-8, 0.75, 2)}
          shoppingList={["aisle-4", "checkout"]}
          simSpeedRef={simSpeedRef}
        />
      </Canvas>
    </div>
  );
}
