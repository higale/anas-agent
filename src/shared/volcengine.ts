export interface VolcengineCredentials {
  volcengineAccessKeyId: string
  volcengineSecretAccessKey: string
}

export type VolcengineAction = 'QueryBalanceAcct' | 'GetInferenceUsage' | 'GetAFPUsage' | 'GetPersonalPlan' | 'ListArkAgentPlanModel'

export function volcengineApiUrl(action: VolcengineAction): string {
  const billing = action === 'QueryBalanceAcct'
  const host = billing ? 'open.volcengineapi.com' : 'ark.cn-beijing.volcengineapi.com'
  return 'https://' + host + '/?Action=' + action + '&Version=' + (billing ? '2022-01-01' : '2024-01-01')
}
