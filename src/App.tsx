import RetailSimulation from "./components/RetailSimulation";
import { AgentTrackerProvider } from "./providers/AgentTrackerProvider";

function App() {
  return (
    <main>
      <AgentTrackerProvider>
        <RetailSimulation />
      </AgentTrackerProvider>
    </main>
  );
}

export default App;
