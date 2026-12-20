import { Bot, ClipboardCheck } from "lucide-react";
import { DotBadge } from "@/components/ui";
import type { MenuItem } from "@/components/ui/Menu";
import { t } from "@/lib/i18n";
import { routes } from "@/lib/route/routes";

export function pendingMenuItems(
  { pendingCount, agentPendingCount }: { pendingCount: number; agentPendingCount: number },
  navigate: (path: string) => void,
): MenuItem[] {
  const items: MenuItem[] = [];
  if (pendingCount > 0) {
    items.push({
      description: t("{pendingCount} 条待入账", { pendingCount }),
      icon: (
        <DotBadge show>
          <ClipboardCheck size={18} />
        </DotBadge>
      ),
      label: t("待确认"),
      onSelect: () => navigate(routes.billsPending),
    });
  }
  items.push({
    description: agentPendingCount
      ? t("{count} 条待确认", { count: agentPendingCount })
      : undefined,
    icon: (
      <DotBadge show={agentPendingCount > 0}>
        <Bot size={18} />
      </DotBadge>
    ),
    label: t("智能体待确认"),
    onSelect: () => navigate(routes.agentPending),
  });
  return items;
}
