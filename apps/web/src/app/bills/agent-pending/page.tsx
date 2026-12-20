import { AuthGate } from "@/components/auth/AuthGate";
import { RequireLedger } from "@/components/auth/RequireLedger";
import { PendingBillsScreen } from "../pending/PendingBillsScreen";

export default function AgentPendingPage() {
  return (
    <AuthGate mode="protected">
      <RequireLedger>
        <PendingBillsScreen agent />
      </RequireLedger>
    </AuthGate>
  );
}
