import { RoleRouter } from "./routes/RoleRouter.jsx";
import { AskAssistantProvider } from "./AskAssistant.jsx";
import "../styles.css";
import "../styles/workspace-consistency.css";

export function App({ actor }) {
  return <AskAssistantProvider actor={actor}><RoleRouter actor={actor} /></AskAssistantProvider>;
}
