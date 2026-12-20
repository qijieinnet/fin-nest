import { AuthGate } from "@/components/auth/AuthGate";
import { RequireLedger } from "@/components/auth/RequireLedger";
import { AgentRequestDetail } from "../AgentRequestDetail";

export default async function AgentRequestDetailPage({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  const { requestId } = await params;
  return (
    <AuthGate mode="protected">
      <RequireLedger>
        <AgentRequestDetail requestId={requestId} />
      </RequireLedger>
    </AuthGate>
  );
}
