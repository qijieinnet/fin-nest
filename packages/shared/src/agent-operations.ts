/** MCP 业务申请沿用工具名，供 API、通知和前端共用。 */
export const AGENT_OPERATION_LABELS = {
  create_account: "新建账户",
  update_account: "修改账户",
  create_sub_account: "新建子账户",
  update_sub_account: "修改子账户",
  create_item: "新建物品",
  update_item: "修改物品",
  scrap_item: "报废或转卖物品",
  restore_item: "恢复物品",
  create_item_type: "新建物品类型",
  create_subscription: "新建订阅",
  update_subscription: "修改订阅",
  terminate_subscription: "退订",
  resume_subscription: "恢复订阅",
  create_subscription_category: "新建订阅分类",
  create_insurance: "新建保险",
  update_insurance: "修改保险",
  terminate_insurance: "终止保险",
  resume_insurance: "恢复保险",
  create_plan: "新建计划",
  update_plan: "修改计划",
  stop_plan: "停止计划",
  restore_plan: "恢复计划",
  set_monthly_budget: "设置月度总预算",
  set_category_budget: "设置分类预算",
  delete_category_budget: "删除分类预算",
} as const;

export type AgentOperation = keyof typeof AGENT_OPERATION_LABELS;

export function isAgentOperation(kind: string): kind is AgentOperation {
  return Object.hasOwn(AGENT_OPERATION_LABELS, kind);
}
