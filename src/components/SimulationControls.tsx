import { useState, useRef, useCallback } from "react";

/* ============================================================================
 * SIMULATION CONTROLS (speed + pause)
 * Mutates a shared ref rather than lifted React state, so dragging the
 * slider never re-renders the <Canvas> / agent tree — only this small panel.
 * ==========================================================================*/
const panelStyle: React.CSSProperties = {
  position: "absolute",
  top: 16,
  left: 16,
  background: "rgba(15, 23, 42, 0.9)",
  color: "#e2e8f0",
  padding: "12px 14px",
  borderRadius: 6,
  fontSize: 12,
  fontFamily: "sans-serif",
  border: "1px solid #334155",
  minWidth: 200,
  zIndex: 10,
};
const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  marginBottom: 6,
};
const buttonStyle: React.CSSProperties = {
  background: "#1e293b",
  color: "#e2e8f0",
  border: "1px solid #334155",
  borderRadius: 4,
  padding: "4px 10px",
  fontSize: 12,
  cursor: "pointer",
  marginBottom: 4,
};

interface SimulationControlsProps {
  simSpeedRef: React.RefObject<number>;
  showNavGraph: boolean;
  onToggleNavGraph: () => void;
}

export function SimulationControls({
  simSpeedRef,
  showNavGraph,
  onToggleNavGraph,
}: SimulationControlsProps) {
  const [speed, setSpeed] = useState(simSpeedRef.current);
  const [paused, setPaused] = useState(false);
  const lastSpeedRef = useRef(simSpeedRef.current);

  const handleSpeedChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const next = Number(e.target.value);
      lastSpeedRef.current = next;
      setSpeed(next);
      if (!paused) simSpeedRef.current = next;
    },
    [paused, simSpeedRef],
  );

  const togglePause = useCallback(() => {
    setPaused((prevPaused) => {
      const nextPaused = !prevPaused;
      simSpeedRef.current = nextPaused ? 0 : lastSpeedRef.current;
      return nextPaused;
    });
  }, [simSpeedRef]);

  return (
    <div style={panelStyle}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>Simulation</div>

      <label style={rowStyle}>
        <span>Speed</span>
        <input
          type="range"
          min={0.25}
          max={3}
          step={0.25}
          value={speed}
          onChange={handleSpeedChange}
          disabled={paused}
          style={{ flex: 1 }}
        />
        <span style={{ width: 34, textAlign: "right" }}>
          {speed.toFixed(2)}x
        </span>
      </label>

      <button type="button" onClick={togglePause} style={buttonStyle}>
        {paused ? "Resume" : "Pause"}
      </button>

      <label style={{ ...rowStyle, marginTop: 8, cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={showNavGraph}
          onChange={onToggleNavGraph}
        />
        <span>Show nav graph</span>
      </label>
    </div>
  );
}
