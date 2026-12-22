import { z } from 'zod'
import type { UsageContent, UsageLine } from '@shared/usageMeter'

function timestamp(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 8.64e15 ? value : undefined;
}
function resetDescription(end: number, zh: boolean, now: number): string {
    const remaining = end - now;
    if (remaining <= 0)
        return zh ? '周期已结束，待刷新' : 'Window ended; awaiting refresh';
    if (remaining < 60000)
        return zh ? '不到 1 分钟后重置' : 'Resets in <1m';
    const minutes = Math.ceil(remaining / 60000);
    const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), mins = minutes % 60;
    const parts: [number, string, string][] = days ? [[days, '天', 'd'], [hours, '小时', 'h']] : [[hours, '小时', 'h'], [mins, '分钟', 'm']];
    const duration = parts.filter(([value]) => value).map(([value, cn, en]) => zh ? `${value} ${cn}` : `${value}${en}`).join(' ');
    return zh ? `约 ${duration}后重置` : `Resets in ${duration}`;
}
function quotaPercent(value: unknown): number {
    if (typeof value !== 'string' || !/^\d+(?:\.\d+)?%$/.test(value))
        throw new Error('response');
    const percent = Number(value.slice(0, -1));
    if (!Number.isFinite(percent)) throw new Error('response');
    return percent;
}
function parseQuota(payload: any, language: string, now = Date.now()) {
    const status = payload?.base_resp?.status_code;
    if (status !== 0)
        throw new Error([1016, 1003].includes(status) ? 'auth' : status === 1002 ? 'rate' : 'response');
    if (!Array.isArray(payload.model_remains)) throw new Error('response');
    const rows = payload.model_remains.filter((row: any) => row?.model_name === 'general');
    if (!rows.length) throw new Error('quota');
    if (rows.length !== 1) throw new Error('response');
    const row = rows[0], zh = language.startsWith('zh');
    const lines = [], detailGroups = [];
    const formatPercent = (value: number) => `${Number(value.toFixed(2))}%`;
    for (const [period, endKey, label, compactLabel] of [
        ['interval', 'end_time', zh ? '5h 限额' : '5h limit', '5h'],
        ['weekly', 'weekly_end_time', zh ? '周限额' : 'Weekly limit', zh ? '周' : '1w']
    ]) {
        const prefix = `current_${period}_`;
        const state = row[prefix + 'status'];
        if (state === 3) continue;
        if (state !== 1 && state !== 2) throw new Error('response');
        const total = quotaPercent(row[prefix + 'total_percent']);
        const used = quotaPercent(row[prefix + 'used_percent']);
        if (total <= 0 || (state === 1 && used > total)) throw new Error('response');
        // An exhausted window may have rounded percentages. Other windows remain independent.
        const remaining = state === 2 ? 0 : total - used;
        const end = timestamp(row[endKey]);
        lines.push({ label, compactLabel, value: formatPercent(remaining), progress: remaining / total,
            ...(end ? { description: resetDescription(end, zh, now),
                detail: `${zh ? '重置时间' : 'Resets'}: ${new Date(end).toLocaleString(language)}` } : {}) });
        detailGroups.push({ summary: label, text: [
            `${zh ? '总额度' : 'Total quota'}: ${formatPercent(total)}`,
            `${zh ? '已用' : 'Used'}: ${formatPercent(used)}`
        ].join('\n') });
    }
    if (!lines.length) throw new Error('quota');
    return { lines, detailGroups };
}
function parseGlmQuota(payload: any, language: string, now = Date.now()): any {
    if (payload?.code !== 200 || payload.success === false) {
        if ([401, 403, 1001, 1002, 1003].includes(payload?.code))
            throw new Error('auth');
        if (payload?.code === 429)
            throw new Error('rate');
        if (typeof payload?.msg === 'string' && /不存在\s*coding\s*plan|(?:no|not have|not exist).*coding\s*plan|coding\s*plan.*(?:not exist|not found)/i.test(payload.msg))
            throw new Error('glm_plan');
        throw new Error('response');
    }
    const limits: any = payload.data?.limits;
    if (!Array.isArray(limits))
        throw new Error('response');
    const zh = language.startsWith('zh'), lines: any = [], detailGroups: any = [];
    // Match the official console: credit plans use CREDIT_LIMIT, older plans use
    // TOKENS_LIMIT and a separate monthly MCP allowance. Percentage means used.
    const creditPlan: any = limits.some((row: any) => row?.type === 'CREDIT_LIMIT');
    const planType = creditPlan ? 'CREDIT_LIMIT' : 'TOKENS_LIMIT';
    for (const [type, unit, number, label, compactLabel] of [
        [planType, 3, 5, zh ? '5 小时额度剩余' : '5-hour quota remaining', '5h'],
        [planType, 6, 1, zh ? '每周额度剩余' : 'Weekly quota remaining', zh ? '周' : '1w'],
        ...(!creditPlan ? [['TIME_LIMIT', 5, 1, zh ? 'MCP 每月额度剩余' : 'MCP monthly quota remaining', 'MCP']] : [])
    ]) {
        const matches: any = limits.filter((row: any) => row?.type === type && row.unit === unit);
        if (!matches.length)
            continue;
        const row: any = matches[0];
        if (matches.length !== 1 || (row.number != null && row.number !== number)
            || typeof row.percentage !== 'number' || !Number.isFinite(row.percentage) || row.percentage < 0 || row.percentage > 100)
            throw new Error('response');
        const remaining = 100 - row.percentage;
        const end = timestamp(row.nextResetTime);
        lines.push({ label, compactLabel, value: `${Number(remaining.toFixed(1))}%`, progress: remaining / 100,
            ...(end ? { description: resetDescription(end, zh, now) } : {}) });
        if (end)
            detailGroups.push({ summary: label, text: `${zh ? '重置时间' : 'Resets'}: ${new Date(end).toLocaleString(language)}` });
    }
    if (!lines.length)
        throw new Error('glm_quota');
    return { lines, detailGroups };
}
function parseBalance(payload: any, language: string): any {
    if (typeof payload?.is_available !== 'boolean' || !Array.isArray(payload.balance_infos))
        throw new Error('response');
    const zh = language.startsWith('zh');
    const currencies = new Set<string>();
    const lines: any = payload.balance_infos.map((row: any) => {
        if (!row || !['CNY', 'USD'].includes(row.currency) || currencies.has(row.currency))
            throw new Error('response');
        currencies.add(row.currency);
        for (const key of ['total_balance', 'granted_balance', 'topped_up_balance']) {
            // Keep decimal strings intact: small balances must not round down to zero.
            if (typeof row[key] !== 'string' || row[key].length > 128 || !/^-?\d+(?:\.\d+)?$/.test(row[key]))
                throw new Error('response');
        }
        return { label: `${row.currency} ${zh ? '可用余额' : 'available'}`, compactRole: 'balance', compactLabel: row.currency, value: row.total_balance,
            breakdown: [
                { label: zh ? '赠金余额' : 'Granted balance', value: row.granted_balance },
                { label: zh ? '充值余额' : 'Topped-up balance', value: row.topped_up_balance }
            ] };
    });
    if (!lines.length && payload.is_available)
        throw new Error('response');
    return { lines, notice: payload.is_available ? undefined : (zh ? '余额不足，暂不可调用 API。' : 'Insufficient balance for API calls.') };
}
function numberText(value: unknown): string {
    if (typeof value !== 'number' || !Number.isFinite(value))
        throw new Error('response');
    return String(value);
}
function mimoMoney(value: unknown): bigint {
    if (typeof value !== 'string' || value.length > 128 || !/^-?\d+\.\d{2}$/.test(value))
        throw new Error('response');
    return BigInt(value.replace('.', ''));
}
function parseMimoBalance(payload: any, language: string): any {
    if (payload?.object !== 'balance' || typeof payload.is_available !== 'boolean'
        || !Array.isArray(payload.balance_infos) || payload.balance_infos.length !== 1)
        throw new Error('response');
    const row: any = payload.balance_infos[0], zh = language.startsWith('zh');
    if (!row || typeof row.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency))
        throw new Error('response');
    const fields = [
        ['total_available', zh ? '总余额（含冻结）' : 'Total balance (including frozen)'],
        ['cash_balance', zh ? '现金余额' : 'Cash balance'],
        ['gift_balance', zh ? '赠金余额' : 'Gift balance'],
        ['frozen_balance', zh ? '冻结金额' : 'Frozen balance'],
        ['credit_limit', zh ? '授信额度' : 'Credit limit'],
        ['credit_available', zh ? '可用授信额度' : 'Available credit']
    ];
    const amounts: Record<string, bigint> = Object.fromEntries(fields.map(([key]) => [key, mimoMoney(row[key])]));
    if (amounts.frozen_balance < 0n)
        throw new Error('response');
    // MiMo total_available includes the frozen amount. Subtract in integer cents
    // so the spendable balance stays exact, including large and negative values.
    const available = amounts.total_available - amounts.frozen_balance;
    const absolute = available < 0n ? -available : available;
    const value = `${available < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
    return { lines: [{ label: `${row.currency} ${zh ? '可用余额' : 'available'}`, compactRole: 'balance', compactLabel: row.currency, value,
                breakdown: fields.map(([key, label]) => ({ label, value: `${row.currency} ${row[key]}` })) }],
        notice: payload.is_available ? undefined : (zh ? '余额不足，暂不可调用 API。' : 'Insufficient balance for API calls.') };
}
const dailyAmount = z.string().max(128).regex(/^\d+\.\d{6}$/).transform(value => BigInt(value.replace('.', '')))
const dailyFields = {
    date: z.string(), currency: z.string().regex(/^[A-Z]{3}$/), consumed_amount: dailyAmount,
    request_count: z.number().int().nonnegative()
}
const dailyUsage = z.object({
    object: z.literal('list'),
    data: z.array(z.discriminatedUnion('resource_type', [
        z.object({ ...dailyFields, resource_type: z.literal('model'), total_tokens: z.number().int().nonnegative() }),
        z.object({ ...dailyFields, resource_type: z.literal('plugin') })
    ]))
})

export function parseMimoDaily(payload: unknown, language: string, date: string): UsageContent {
    const result = dailyUsage.safeParse(payload)
    if (!result.success) throw new Error('response')
    const zh = language.startsWith('zh')
    const title = zh ? '账户日用量' : 'Account daily usage'
    const totals = new Map<string, { model: bigint; plugin: bigint; requests: bigint; tokens: bigint }>()
    for (const row of result.data.data) {
        if (row.date !== date) throw new Error('response')
        const sum = totals.get(row.currency) ?? { model: 0n, plugin: 0n, requests: 0n, tokens: 0n }
        sum[row.resource_type] += row.consumed_amount
        sum.requests += BigInt(row.request_count)
        if (row.resource_type === 'model') sum.tokens += BigInt(row.total_tokens)
        totals.set(row.currency, sum)
    }
    const lines: UsageLine[] = []
    for (const [currency, sum] of totals) {
        const money = (value: bigint) => `${currency} ${value / 1000000n}.${String(value % 1000000n).padStart(6, '0')}`
        lines.push({
            label: zh ? '账户今日消费（UTC）' : 'Account spend today (UTC)', compactRole: 'spend', compactLabel: zh ? '今日' : 'Today',
            value: money(sum.model + sum.plugin),
            explanation: `${date} UTC · ${zh ? '账户汇总，已扣折扣，未抵扣赠金。' : 'Account total after discounts, before gift credits.'}`,
            breakdown: [
                { label: zh ? '模型消费' : 'Model spend', value: money(sum.model) },
                { label: zh ? '插件消费' : 'Plugin spend', value: money(sum.plugin) },
                { label: zh ? '请求次数' : 'Requests', value: String(sum.requests) },
                { label: zh ? '模型 Token 数' : 'Model tokens', value: String(sum.tokens) }
            ]
        })
    }
    return { title, lines, detailGroups: lines.length ? undefined : [{ text: zh ? '今日（UTC）暂无消费记录。' : 'No spend recorded today (UTC).' }] }
}

function mimoPeriodTime(value: unknown): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))
        throw new Error('response');
    const iso = value.replace(' ', 'T') + '.000Z';
    const time = Date.parse(iso);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== iso)
        throw new Error('response');
    return time;
}
function parseMimoQuota(payload: any, language: string, now = Date.now()): any {
    if (payload?.object !== 'token_plan' || typeof payload.plan_code !== 'string' || !payload.plan_code
        || typeof payload.auto_renew !== 'boolean' || typeof payload.claw_enabled !== 'boolean')
        throw new Error('response');
    const quota: any = payload.quota, zh = language.startsWith('zh');
    if (!quota || !['total_credits', 'used_credits', 'remaining_credits'].every((key) => Number.isSafeInteger(quota[key]) && quota[key] >= 0)
        || quota.remaining_credits !== Math.max(0, quota.total_credits - quota.used_credits))
        throw new Error('response');
    const start = mimoPeriodTime(payload.period?.start_at), end = mimoPeriodTime(payload.period?.end_at);
    if (end <= start)
        throw new Error('response');
    const progress = quota.total_credits > 0 ? quota.remaining_credits / quota.total_credits : undefined;
    const credits = (value: number) => `${new Intl.NumberFormat(language).format(value)} Credits`;
    return { lines: [{ label: zh ? '套餐额度剩余' : 'Plan quota remaining', compactLabel: zh ? '套餐' : 'Plan',
                value: progress === undefined ? credits(quota.remaining_credits) : `${Number((progress * 100).toFixed(2))}%`, progress,
                description: `${zh ? '周期结束' : 'Period ends'}: ${new Date(end).toLocaleString(language)}`,
                breakdown: [
                    { label: zh ? '总额度' : 'Total quota', value: credits(quota.total_credits) },
                    { label: zh ? '已用' : 'Used', value: credits(quota.used_credits) },
                    { label: zh ? '剩余额度' : 'Remaining credits', value: credits(quota.remaining_credits) }
                ] }], detailGroups: [{ summary: zh ? '个人 Token Plan' : 'Personal Token Plan', text: [
                    `${zh ? '套餐' : 'Plan'}: ${payload.plan_code}`,
                    `${zh ? '周期开始' : 'Period starts'}: ${new Date(start).toLocaleString(language)}`,
                    `${zh ? '自动续费' : 'Auto-renew'}: ${payload.auto_renew ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off')}`,
                    `MiMo Claw: ${payload.claw_enabled ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off')}`
                ].join('\n') }], notice: end <= now ? (zh ? '当前套餐周期已结束，请刷新查询。' : 'The current plan period has ended. Refresh to check.') : undefined };
}
function parseGlmBalance(payload: any, language: string): any {
    if (payload?.code !== 200 || payload.success === false) {
        if ([401, 403, 1001, 1002, 1003].includes(payload?.code))
            throw new Error('auth');
        if (payload?.code === 429)
            throw new Error('rate');
        throw new Error('response');
    }
    const zh = language.startsWith('zh'), data: any = payload.data;
    const available = numberText(data?.availableBalance);
    const breakdown = [
        ['rechargeAmount', zh ? '累计充值' : 'Total top-ups'],
        ['totalSpendAmount', zh ? '累计消费' : 'All-time spend'],
        ['frozenBalance', zh ? '冻结余额' : 'Frozen balance']
    ].filter(([key]) => data[key] != null).map(([key, label]) => ({ label, value: `CNY ${numberText(data[key])}`,
        compactSpendLabel: key === 'totalSpendAmount' ? (zh ? '累计' : 'Spent') : undefined }));
    // Wallet balance does not include resource packages or Coding Plan allowances;
    // zero or negative cash alone cannot establish whether model calls are available.
    return { lines: [{ label: zh ? 'CNY 可用余额' : 'CNY available', compactRole: 'balance', compactLabel: 'CNY', value: available, breakdown,
                explanation: zh ? '账户余额，不包含资源包与 Coding Plan 额度。' : 'Account balance; excludes resource packages and Coding Plan quotas.' }] };
}
function parseMoonshot(payload: any, language: string, currency: string): any {
    if (payload?.code !== 0 || payload.status !== true || !payload.data)
        throw new Error('response');
    const zh = language.startsWith('zh'), data: any = payload.data;
    const available = numberText(data.available_balance), cash = numberText(data.cash_balance), voucher = numberText(data.voucher_balance);
    if (data.voucher_balance < 0)
        throw new Error('response');
    return { lines: [{ label: `${currency} ${zh ? '可用余额' : 'available'}`, compactRole: 'balance', compactLabel: currency, value: available,
                breakdown: [{ label: zh ? '代金券余额' : 'Voucher balance', value: voucher }, { label: zh ? '现金余额' : 'Cash balance', value: cash }] }],
        notice: data.available_balance <= 0 ? (zh ? '余额不足，暂不可调用 API。' : 'Insufficient balance for API calls.') : undefined };
}

const resetAt = z.iso.datetime({ offset: true }).transform(Date.parse).optional().catch(undefined)
function resetLabel(time: number | undefined, language: string) {
    return time === undefined ? undefined : `${language.startsWith('zh') ? '重置' : 'Resets'} ${new Date(time).toLocaleString(language)}`
}

function remainingAllowance(limit: number, used: number) {
    const remaining = Math.max(0, limit - used)
    return { amount: Number(remaining.toPrecision(12)), progress: limit > 0 ? remaining / limit : undefined }
}

// The gateway reports USD as decimal strings. An unreadable pass balance is null, not zero.
const usd = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/).transform(Number)]).pipe(z.number())
const credit = usd.pipe(z.number().nonnegative())
const vercelCredits = z.object({
    balance: usd,
    total_used: credit.optional().catch(undefined),
    token_pass: z.object({
        remaining: credit.nullable().catch(null),
        resets_at: resetAt,
        window: z.object({ limit: credit, used: credit, resets_at: resetAt }).nullish().catch(undefined)
    }).nullish()
})

export function parseVercel(payload: unknown, language: string): UsageContent {
    const result = vercelCredits.safeParse(payload)
    if (!result.success) throw new Error('response')
    const { balance, total_used, token_pass: pass } = result.data
    const zh = language.startsWith('zh')
    const lines: UsageLine[] = [{
        label: zh ? '团队余额 (USD)' : 'Team balance (USD)', compactRole: 'balance', compactLabel: 'USD', value: String(balance),
        breakdown: total_used === undefined ? undefined : [{ label: zh ? '累计消费' : 'Total spend', compactSpendLabel: zh ? '累计' : 'Spent', value: `USD ${total_used}` }]
    }]
    if (pass?.remaining != null) lines.push({
        label: zh ? 'Token Pass 剩余' : 'Token Pass remaining', compactLabel: 'Pass', value: `$${pass.remaining}`,
        description: resetLabel(pass.resets_at, language)
    })
    if (pass?.window) {
        const { limit, used, resets_at } = pass.window
        const { amount, progress } = remainingAllowance(limit, used)
        lines.push({
            label: zh ? '5 小时剩余' : '5-hour remaining', compactLabel: '5h',
            value: `$${amount}`, progress,
            description: resetLabel(resets_at, language),
            breakdown: [{ label: zh ? '已用 / 上限' : 'Used / limit', value: `$${used} / $${limit}` }]
        })
    }
    return { title: 'Vercel AI Gateway', lines, notice: pass?.remaining === null
        ? zh ? '暂时无法读取 Token Pass 余额。' : 'Token Pass balance is temporarily unavailable.' : undefined }
}

const syntheticQuotas = z.object({ subscription: z.object({
    limit: z.number().nonnegative(), requests: z.number().nonnegative(), renewsAt: resetAt
}) })

export function parseSynthetic(payload: unknown, language: string): UsageContent {
    const result = syntheticQuotas.safeParse(payload)
    if (!result.success) throw new Error('response')
    const { limit, requests, renewsAt } = result.data.subscription
    const zh = language.startsWith('zh')
    const { amount, progress } = remainingAllowance(limit, requests)
    return { title: 'Synthetic', lines: [{
        label: zh ? '剩余请求额度' : 'Requests remaining', compactLabel: zh ? '剩余' : 'Left',
        value: `${amount} / ${limit}`, progress,
        description: resetLabel(renewsAt, language), breakdown: [{ label: zh ? '已用' : 'Used', value: String(requests) }]
    }] }
}

const creditsSchema = z.object({ data: z.object({
    total_credits: z.number().nonnegative(), total_usage: z.number().nonnegative(),
    grant_credits: z.number().nonnegative().optional(), grant_usage: z.number().nonnegative().optional()
}) })

export function parseOpenRouterCredits(payload: unknown, language: string): UsageContent {
    const result = creditsSchema.safeParse(payload)
    if (!result.success) throw new Error('response')
    const { total_credits, total_usage, grant_credits, grant_usage } = result.data.data
    const zh = language.startsWith('zh')
    const breakdown = [
        { label: zh ? '已购积分' : 'Purchased credits', value: String(total_credits) },
        { label: zh ? '已用积分' : 'Credits used', value: String(total_usage) }
    ]
    if (grant_credits !== undefined) breakdown.push({ label: zh ? '有效赠额' : 'Active grants', value: String(grant_credits) })
    if (grant_usage !== undefined) breakdown.push({ label: zh ? '赠额已用（含预留）' : 'Grant usage (incl. reservations)', value: String(grant_usage) })
    return { title: 'OpenRouter', lines: [{
        label: zh ? '账户剩余积分' : 'Account credits left', compactRole: 'balance', compactLabel: zh ? '账户' : 'Account',
        value: String(Number((total_credits - total_usage).toFixed(12))), breakdown,
        explanation: zh ? '已购积分减去已用积分。有效赠额可能受模型或期限限制，单独列出。'
            : 'Purchased credits less usage. Grants may have restrictions or expire and are listed separately.'
    }] }
}

function parseOpenRouter(payload: any, language: string): any {
    const data: any = payload?.data, zh = language.startsWith('zh');
    if (!data || (data.limit !== null && (typeof data.limit !== 'number' || data.limit < 0)))
        throw new Error('response');
    if (data.limit !== null)
        numberText(data.limit);
    const unlimited = data.limit === null;
    if (unlimited && data.limit_remaining !== null)
        throw new Error('response');
    const remaining = unlimited ? (zh ? '未设上限' : 'No cap') : `USD ${numberText(data.limit_remaining)}`;
    const spendKey = data.usage_daily !== undefined ? 'usage_daily' : 'usage';
    const breakdown: NonNullable<UsageLine['breakdown']> = [[zh ? '累计消费' : 'All-time spend', 'usage'], [zh ? '今日消费（UTC）' : 'Daily spend (UTC)', 'usage_daily'],
        [zh ? '本周消费（UTC）' : 'Weekly spend (UTC)', 'usage_weekly'], [zh ? '本月消费（UTC）' : 'Monthly spend (UTC)', 'usage_monthly']]
        .filter(([, key]) => key === 'usage' || data[key] !== undefined)
        .map(([label, key]) => {
        const value = numberText(data[key]);
        if (data[key] < 0)
            throw new Error('response');
        return { label, value: `USD ${value}`, compactSpendLabel: key !== spendKey ? undefined
            : key === 'usage_daily' ? (zh ? '密钥今日' : 'Key today') : (zh ? '密钥累计' : 'Key spent') };
    });
    if (!unlimited)
        breakdown.unshift({ label: zh ? '密钥额度上限' : 'Key spending cap', value: `USD ${data.limit}` });
    if (data.limit_reset != null) {
        const resets: Record<string, string> = { daily: zh ? '每天' : 'Daily', weekly: zh ? '每周' : 'Weekly', monthly: zh ? '每月' : 'Monthly' };
        if (!Object.hasOwn(resets, data.limit_reset))
            throw new Error('response');
        breakdown.push({ label: zh ? '额度重置周期' : 'Cap reset interval', value: resets[data.limit_reset] });
    }
    if (data.expires_at != null) {
        const expires = typeof data.expires_at === 'string' ? Date.parse(data.expires_at) : NaN;
        if (!Number.isFinite(expires))
            throw new Error('response');
        breakdown.push({ label: zh ? '密钥到期时间' : 'Key expires', value: new Date(expires).toLocaleString(language) });
    }
    return { lines: [{ label: zh ? '密钥剩余额度' : 'Key remaining credits', compactRole: unlimited ? 'detail' : 'limit', compactLabel: zh ? '密钥' : 'Key', value: remaining,
                explanation: zh ? '仅当前 API Key 的额度，不代表账户余额。' : 'Current API key cap; not the account balance.', breakdown }] };
}
export { parseQuota, parseBalance, parseGlmQuota, parseMimoBalance, parseMimoQuota, parseGlmBalance, parseMoonshot, parseOpenRouter };
