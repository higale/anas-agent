import { createHash, createHmac } from 'node:crypto';
import { compactTokenReading, type UsageEndpoint, type UsageLine } from '@shared/usageMeter';
// Cloud API credentials identify a cloud account, independently of the model API key.
// https://cloud.tencent.com/document/api/555/20253
// https://cloud.tencent.com/document/api/1823/132340
// https://cloud.tencent.com/document/api/1823/140967
export function title(kind: string) {
    return kind === 'plan' ? 'Tencent Token Plan' : kind === 'usage' ? 'Tencent TokenHub' : 'Tencent Cloud';
}

const personalProducts = ['personal', 'personal-hunyuan'];
function monthStart(now = Date.now()): string {
    // Request calendar months in China Standard Time in both regions.
    return new Date(now + 8 * 3600000).toISOString().slice(0, 7) + '-01T00:00:00+08:00';
}
function usageWindows(start: string, end: string) {
    const today = new Date(Date.parse(end) + 8 * 3600000).toISOString().slice(0, 10) + 'T00:00:00+08:00';
    const days = (Date.parse(today) - Date.parse(start)) / 86400000;
    const windows: { StartTime: string; EndTime: string; Period: number }[] = [];
    // Coarse aggregates can omit the current day. Never query today's usage through
    // the monthly/day-level rollup, even when it returns a successful zero response.
    if (days > 0)
        windows.push({ StartTime: start, EndTime: today, Period: days <= 1 ? 60 : days <= 5 ? 300 : days <= 10 ? 3600 : 86400 });
    if (Date.parse(end) > Date.parse(today))
        windows.push({ StartTime: today, EndTime: end, Period: 60 });
    return windows;
}
function signedRequest(service: string, version: string, action: string, params: Record<string, unknown>, auth: { id: string; key: string }, region: string | undefined, now = Date.now()) {
    const host = `${service}.tencentcloudapi.com`;
    const timestamp = Math.floor(now / 1000);
    const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
    const body = JSON.stringify(params);
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();
    const signedHeaders = 'content-type;host;x-tc-action';
    const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
    const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, hash(body)].join('\n');
    const scope = `${date}/${service}/tc3_request`;
    const stringToSign = ['TC3-HMAC-SHA256', timestamp, scope, hash(canonicalRequest)].join('\n');
    const signingKey = hmac(hmac(hmac(`TC3${auth.key}`, date), service), 'tc3_request');
    const signature = hmac(signingKey, stringToSign).toString('hex');
    return { url: `https://${host}/`, options: { method: 'POST', body, headers: {
                'Content-Type': 'application/json; charset=utf-8', 'X-TC-Action': action, 'X-TC-Version': version,
                'X-TC-Timestamp': String(timestamp), ...(region ? { 'X-TC-Region': region } : {}),
                Authorization: `TC3-HMAC-SHA256 Credential=${auth.id}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
            } } };
}
function response(payload: any): any {
    const data: any = payload?.Response;
    if (!data || typeof data !== 'object' || Array.isArray(data))
        throw new Error('response');
    if (data.Error) {
        const code: any = data.Error.Code;
        if (typeof code !== 'string')
            throw new Error('response');
        // Never propagate the upstream message, which may contain request information.
        throw new Error(code.startsWith('AuthFailure') ? 'tencent_auth'
            : code.startsWith('UnauthorizedOperation') ? 'tencent_permission'
                : code.startsWith('RequestLimitExceeded') ? 'rate' : 'response');
    }
    return data;
}
function validBalance(data: any): any {
    if (typeof data.RealBalance !== 'number' || !Number.isFinite(data.RealBalance))
        throw new Error('response');
    const result: any = { RealBalance: data.RealBalance };
    for (const key of ['CashAccountBalance', 'IncomeIntoAccountBalance', 'PresentAccountBalance', 'FreezeAmount', 'OweAmount']) {
        if (data[key] == null)
            continue;
        if (typeof data[key] !== 'number' || !Number.isFinite(data[key]))
            throw new Error('response');
        result[key] = data[key];
    }
    return result;
}
function validUsage(data: any): any {
    const stats: any = data.TotalStats;
    if (!stats || !Number.isSafeInteger(stats.TotalToken) || stats.TotalToken < 0)
        throw new Error('response');
    const result: any = { TotalToken: stats.TotalToken };
    for (const key of ['InputTotalToken', 'OutputTotalToken', 'CacheTotalToken']) {
        if (stats[key] == null)
            continue;
        if (!Number.isSafeInteger(stats[key]) || stats[key] < 0)
            throw new Error('response');
        result[key] = stats[key];
    }
    return result;
}
function planDate(value: unknown) {
    if (typeof value !== 'string')
        throw new Error('response');
    // Date-only cycle ends have no reset time. Preserve their precision; timezone-
    // less timestamps in Guangzhou and Singapore use UTC+8.
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
    const normalized = value.replace(' ', 'T');
    const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized);
    if (!dateOnly && !local && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(normalized))
        throw new Error('response');
    if (!dateOnly && (Number(normalized.slice(11, 13)) > 23 || Number(normalized.slice(14, 16)) > 59 || Number(normalized.slice(17, 19)) > 59))
        throw new Error('response');
    const time = Date.parse(dateOnly ? value + 'T00:00:00+08:00' : local ? normalized + '+08:00' : normalized);
    const calendarDay = Date.parse(value.slice(0, 10) + 'T00:00:00Z');
    if (!Number.isFinite(time) || !Number.isFinite(calendarDay) || new Date(calendarDay).toISOString().slice(0, 10) !== value.slice(0, 10))
        throw new Error('response');
    return { value: dateOnly ? value : new Date(time).toISOString(), time, dateOnly };
}
function validPlan(data: any, product: string): any {
    const status: any = typeof data.PackageStatus === 'string' ? data.PackageStatus.toLowerCase() : '';
    if (data.ProductType !== product || !['active', 'processing', 'failed', 'isolated', 'destroyed', 'used_up', 'stopped', 'unpurchased'].includes(status))
        throw new Error('response');
    const result: any = { status };
    if (status === 'unpurchased')
        return result;
    for (const key of ['TotalCredits', 'TotalUsed', 'CycleCredits']) {
        const value: any = data[key];
        if (value == null && (status !== 'active' || key === 'CycleCredits'))
            continue;
        result[key] = quotaNumber(value);
    }
    for (const key of ['InputToken', 'OutputToken', 'CacheToken', 'TotalCycles', 'CurrentCycle', 'RemainCycles']) {
        if (data[key] == null)
            continue;
        if (!Number.isSafeInteger(data[key]) || data[key] < 0)
            throw new Error('response');
        result[key] = data[key];
    }
    for (const key of ['StartTime', 'ExpireTime', 'PeriodEndDate']) {
        if (data[key] == null)
            continue;
        result[key] = planDate(data[key]);
    }
    if (result.StartTime && result.ExpireTime && result.ExpireTime.time <= result.StartTime.time)
        throw new Error('response');
    if (data.AutoRenewFlag != null) {
        if (![0, 1].includes(data.AutoRenewFlag))
            throw new Error('response');
        result.AutoRenewFlag = data.AutoRenewFlag;
    }
    return result;
}
function quotaNumber(value: unknown): number {
    if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value) || Number(value) > Number.MAX_SAFE_INTEGER)
        throw new Error('response');
    return Number(value);
}

type PlanSummary = { TeamId: string; Name?: string; ProductType: string; Status: string; StopReason?: string;
    PackageInfo?: { TotalQuota?: string; TotalUsed?: string; ExpireTime?: string; StartTime?: string } };

function enterprisePlan(row: PlanSummary) {
    if (!['enterprise', 'enterprise-auto'].includes(row.ProductType) || !['enable', 'disable'].includes(row.Status))
        throw new Error('response');
    const info = row.PackageInfo;
    const total = info?.TotalQuota == null ? undefined : quotaNumber(info.TotalQuota);
    const used = info?.TotalUsed == null ? undefined : quotaNumber(info.TotalUsed);
    const start = info?.StartTime ? planDate(info.StartTime) : undefined;
    const expiry = info?.ExpireTime ? planDate(info.ExpireTime) : undefined;
    if (start && expiry && start.time >= expiry.time) throw new Error('response');
    return {
        id: row.TeamId, name: (typeof row.Name === 'string' && row.Name.trim()) || row.TeamId,
        tokens: row.ProductType === 'enterprise-auto', enabled: row.Status === 'enable',
        reason: row.StopReason, start, expiry, total, used
    };
}

type EnterprisePlan = ReturnType<typeof enterprisePlan>;
type PlanRequest = (action: 'DescribeTokenPlanPersonalPackage' | 'DescribeTokenPlanList' | 'DescribeTokenPlan', params: Record<string, unknown>) => Promise<any>;

// The list normally includes PackageInfo. Only ask for details when the list lacks quota data.
async function enterprisePlans(request: PlanRequest) {
    const rows = new Map<string, PlanSummary>();
    const errors = new Set<string>();
    let offset = 0;
    try {
        for (;;) {
            const page = await request('DescribeTokenPlanList', { Offset: offset, Limit: 100 });
            if (!Number.isSafeInteger(page.TotalCount) || page.TotalCount < 0 || !Array.isArray(page.TokenPlanSet)
                || page.TokenPlanSet.length > 100 || offset + page.TokenPlanSet.length > page.TotalCount)
                throw new Error('response');
            const previousSize = rows.size;
            for (const row of page.TokenPlanSet) {
                if (typeof row?.TeamId !== 'string' || !row.TeamId.trim() || rows.has(row.TeamId)) {
                    errors.add('response');
                    continue;
                }
                rows.set(row.TeamId, row);
            }
            offset += page.TokenPlanSet.length;
            if (offset === page.TotalCount) break;
            if (rows.size === previousSize) throw new Error('response');
        }
    } catch (error) {
        if (!rows.size) throw error;
        errors.add(queryError(error));
    }
    const plans: EnterprisePlan[] = [];
    for (const row of rows.values()) {
        try {
            let item = row;
            if (row.Status === 'enable' && (row.PackageInfo?.TotalQuota == null || row.PackageInfo.TotalUsed == null)) {
                // A shared deadline or rate limit only prevents further network reads.
                if (errors.has('timeout') || errors.has('rate')) continue;
                const detail = await request('DescribeTokenPlan', { TeamId: row.TeamId });
                if (detail.TeamId !== row.TeamId || detail.ProductType !== row.ProductType) throw new Error('response');
                item = detail;
            }
            plans.push(enterprisePlan(item));
        } catch (error) {
            errors.add(queryError(error));
        }
    }
    return { plans, errors: [...errors] };
}

function queryError(error: unknown) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'auth') return 'tencent_auth';
    return ['tencent_auth', 'tencent_permission', 'tencent_pending', 'rate', 'response', 'network', 'timeout'].includes(code) ? code : 'network';
}
async function query(provider: UsageEndpoint & { showBalance: boolean }, auth: { id: string; key: string }, requestJson: (url: string, options: RequestInit) => Promise<unknown>, signal: AbortSignal): Promise<any> {
    const now = Date.now(), start = monthStart(now), end = new Date(Math.floor(now / 60000) * 60000).toISOString();
    // Finish the individual reads before the service's outer deadline so a stalled
    // plan cannot suppress the other plans or a successful account balance.
    const deadline = provider.kind === 'plan' ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : signal;
    const read = async (service: string, version: string, action: string, params: Record<string, unknown>, region?: string) => {
        const request = signedRequest(service, version, action, params, auth, region, now);
        try {
            deadline.throwIfAborted();
            return response(await requestJson(request.url, { ...request.options, signal: deadline, redirect: 'error' }));
        } catch (error) {
            if (deadline.aborted) throw new Error('timeout');
            throw error;
        }
    };
    const requests: any = [];
    if (provider.showBalance)
        requests.push({ name: 'balance', read: async () => validBalance(await read('billing', '2018-07-09', 'DescribeAccountBalance', {})) });
    if (provider.kind === 'plan') {
        const planRequest: PlanRequest = (action, params) => read('tokenhub', '2026-03-22', action, params, provider.region);
        for (const product of personalProducts)
            requests.push({ name: product,
                read: async () => validPlan(await planRequest('DescribeTokenPlanPersonalPackage', { ProductType: product }), product) });
        if (provider.region === 'ap-singapore')
            requests.push({ name: 'enterprise', read: () => enterprisePlans(planRequest) });
    }
    if (provider.kind === 'usage')
        requests.push({ name: 'usage', read: async () => {
                const windows: any = usageWindows(start, end);
                if (!windows.length)
                    throw new Error('tencent_pending');
                const results: any = await Promise.allSettled(windows.map(async (window: any) => validUsage(await read('tokenhub', '2026-03-22', 'DescribeUsageRankList', { Dimension: 'model', MetricType: 'tokens', ...window, ShowAll: true }, provider.region))));
                // Wait for every segment, so cancellation and the shared timeout still cover
                // outstanding requests. A failed segment must not become a partial monthly sum.
                const failure: any = results.find((result: any) => result.status === 'rejected');
                if (failure)
                    throw failure.reason;
                const total: any = {};
                for (const key of ['TotalToken', 'InputTotalToken', 'OutputTotalToken', 'CacheTotalToken']) {
                    if (!results.every((result: any) => result.value[key] !== undefined))
                        continue;
                    total[key] = results.reduce((sum: any, result: any) => sum + result.value[key], 0);
                }
                return validUsage({ TotalStats: total });
            } });
    const results: any = await Promise.all(requests.map(async (item: any) => {
        try {
            const data: any = await item.read();
            return [item.name, { data }];
        }
        catch (error) {
            return [item.name, { error: queryError(error) }];
        }
    }));
    signal.throwIfAborted();
    const data: any = Object.fromEntries(results);
    if (results.length && results.every(([, item]: any) => item.error))
        throw new Error(results[0][1].error);
    return { ...data, kind: provider.kind, region: provider.region, start, end };
}
const errors: Record<'zh' | 'en', Record<string, string>> = {
    zh: { tencent_config: '请在用量仪表的模型设置中填写腾讯 SecretId 和 SecretKey。',
        tencent_auth: '请检查模型设置中的腾讯 SecretId 和 SecretKey。',
        tencent_pending: '当月用量统计尚未生成，请稍后刷新。',
        tencent_permission: '腾讯查询凭据缺少此项查询权限。', rate: '查询受到限流，请稍后刷新。',
        response: '腾讯接口未返回可识别的数据。', timeout: '腾讯查询超时，请稍后刷新。', network: '腾讯查询失败，请稍后刷新。' },
    en: { tencent_config: 'Enter Tencent SecretId and SecretKey in Usage Meter model settings.',
        tencent_auth: 'Check Tencent SecretId and SecretKey in model settings.',
        tencent_pending: 'Monthly usage statistics are not available yet. Refresh shortly.',
        tencent_permission: 'The Tencent credentials lack permission for this query.', rate: 'Rate limited. Try again later.',
        response: 'Unrecognized Tencent response.', timeout: 'Tencent query timed out. Refresh to retry.', network: 'Tencent query failed. Try again later.' }
};
function enterpriseLine(plan: EnterprisePlan, index: number, language: string, now: number): UsageLine {
    const zh = language.startsWith('zh');
    const { total, used, expiry, start, tokens, reason } = plan;
    const amount = (value: number) => `${value.toLocaleString(language, { maximumFractionDigits: 6 })} ${tokens ? 'tokens' : zh ? '积分' : 'Credits'}`;
    const remaining = total !== undefined && used !== undefined ? Math.max(0, total - used) : undefined;
    let state: string | undefined;
    if (reason === 'DESTROYED') state = zh ? '已销毁' : 'Destroyed';
    else if (expiry && expiry.time <= now) state = zh ? '已到期' : 'Expired';
    else if (start && start.time > now) state = zh ? '未生效' : 'Pending';
    else if (reason === 'EXHAUSTED') state = zh ? '额度用尽' : 'Quota exhausted';
    else if (reason === 'ISOLATED') state = zh ? '已隔离／欠费' : 'Isolated / overdue';
    else if (reason === 'FROZEN') state = zh ? '已冻结' : 'Frozen';
    else if (!plan.enabled || (reason && reason !== 'NORMAL' && reason !== 'none')) state = zh ? '已停用' : 'Disabled';
    const progress = !state && total && remaining !== undefined ? remaining / total : undefined;
    const breakdown = [];
    if (total !== undefined) breakdown.push({ label: zh ? '总额度' : 'Total quota', value: amount(total) });
    if (used !== undefined) breakdown.push({ label: zh ? '已用' : 'Used', value: amount(used) });
    if (remaining !== undefined && !state) breakdown.push({ label: zh ? '剩余额度' : 'Remaining', value: amount(remaining) });
    const product = tokens ? (zh ? '企业轻享' : 'Enterprise Auto') : (zh ? '企业专业' : 'Enterprise Pro');
    return {
        metricId: `tencent-team-${plan.id}`, label: `${product} · ${plan.name}`, compactLabel: `${zh ? '企业' : 'Team'} ${index + 1}`,
        value: state ?? (progress !== undefined ? `${Number((progress * 100).toFixed(2))}%`
            : remaining !== undefined ? amount(remaining) : zh ? '暂无额度数据' : 'Quota unavailable'),
        progress, breakdown,
        description: expiry ? `${zh ? '套餐到期' : 'Plan expires'}: ${new Date(expiry.time).toLocaleString(language)}` : undefined
    };
}

function parse(data: any, language: string, now = Date.now()): any {
    const zh = language.startsWith('zh'), lines: any = [], detailGroups: any = [], failures: string[] = [];
    const format = (value: number) => new Intl.NumberFormat(language, { maximumFractionDigits: 6 }).format(value);
    const money = (value: number) => new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(value / 100);
    const accountLabel = zh ? '云账户可用余额' : 'Cloud account available balance';
    if (data.balance?.data) {
        const balance: any = validBalance(data.balance.data);
        lines.push({ label: accountLabel, compactRole: 'balance', compactLabel: 'CNY', value: money(balance.RealBalance), breakdown: [
                ['CashAccountBalance', zh ? '现金余额' : 'Cash balance'], ['IncomeIntoAccountBalance', zh ? '收益转入' : 'Income transferred'],
                ['PresentAccountBalance', zh ? '赠送余额' : 'Gift balance'], ['FreezeAmount', zh ? '冻结金额' : 'Frozen funds'], ['OweAmount', zh ? '欠费金额' : 'Amount owed']
            ].filter(([key]: any) => balance[key] !== undefined).map(([key, label]: any) => ({ label, value: `CNY ${money(balance[key])}` })) });
    }
    else if (data.balance?.error)
        failures.push(`${accountLabel}: ${errors[zh ? 'zh' : 'en'][data.balance.error]}`);
    const usageLabel = zh ? '本月用量' : 'Usage this month';
    if (data.usage?.data) {
        const usage: any = validUsage({ TotalStats: data.usage.data });
        lines.push({ label: usageLabel, ...compactTokenReading(usage.TotalToken), value: `${format(usage.TotalToken)} tokens`, breakdown: [
                ['InputTotalToken', zh ? '输入' : 'Input'], ['OutputTotalToken', zh ? '输出' : 'Output'], ['CacheTotalToken', zh ? '缓存命中' : 'Cache reads']
            ].filter(([key]: any) => usage[key] !== undefined).map(([key, label]: any) => ({ label, value: `${format(usage[key])} tokens` })) });
        detailGroups.push({ summary: usageLabel, text: [
                `${zh ? '地域' : 'Region'}: ${data.region}`,
                `${new Date(data.start).toLocaleString(language)} – ${new Date(data.end).toLocaleString(language)}`,
                zh ? '当天按分钟统计，历史用量以腾讯汇总为准。' : 'Today uses minute-level statistics; historical usage follows Tencent rollups.'
            ].join('\n') });
    }
    else if (data.usage?.error)
        failures.push(`${usageLabel}: ${errors[zh ? 'zh' : 'en'][data.usage.error]}`);
    if (data.kind === 'plan')
        for (const product of personalProducts) {
            const label = product === 'personal' ? (zh ? '通用 Token Plan' : 'General Token Plan') : 'Hy Token Plan';
            const item: any = data[product];
            if (item?.error) {
                failures.push(`${label}: ${errors[zh ? 'zh' : 'en'][item.error]}`);
                continue;
            }
            const plan: any = item?.data;
            if (!plan)
                continue;
            const states: Record<string, string> = zh
                ? { active: '生效中', processing: '处理中', failed: '创建失败', isolated: '已隔离／欠费', destroyed: '已销毁', used_up: '额度用尽', stopped: '已停止', unpurchased: '未购买' }
                : { active: 'Active', processing: 'Processing', failed: 'Creation failed', isolated: 'Isolated / overdue', destroyed: 'Destroyed', used_up: 'Quota exhausted', stopped: 'Stopped', unpurchased: 'Not purchased' };
            const date = (value: ReturnType<typeof planDate>) => value.dateOnly ? value.value : new Date(value.time).toLocaleString(language);
            const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
            const past = (value: ReturnType<typeof planDate> | undefined) => value && (value.dateOnly ? value.value < today : value.time <= now);
            const ended = past(plan.ExpireTime), cycleEnded = past(plan.PeriodEndDate);
            const state = ended ? (zh ? '已到期，请刷新' : 'Expired; refresh to check') : states[plan.status];
            if (plan.status === 'unpurchased') {
                detailGroups.push({ summary: label, text: `${zh ? '状态' : 'Status'}: ${state}` });
                continue;
            }
            const remaining: any = plan.TotalCredits !== undefined && plan.TotalUsed !== undefined ? Math.max(0, plan.TotalCredits - plan.TotalUsed) : undefined;
            const available = plan.status === 'active' && !ended && !cycleEnded;
            const progress = available && plan.TotalCredits > 0 ? remaining / plan.TotalCredits : undefined;
            const credits = (value: number) => `${format(value)} ${zh ? '积分' : 'Credits'}`;
            const breakdown = [
                ['TotalCredits', zh ? '总额度' : 'Total quota'], ['TotalUsed', zh ? '已用' : 'Used']
            ].filter(([key]) => plan[key] !== undefined).map(([key, name]) => ({ label: name, value: credits(plan[key]) }));
            if (remaining !== undefined)
                breakdown.push({ label: zh ? '剩余额度' : 'Remaining credits', value: credits(remaining) });
            for (const [key, name] of [['InputToken', zh ? '输入' : 'Input'], ['OutputToken', zh ? '输出' : 'Output'], ['CacheToken', zh ? '缓存命中' : 'Cache reads']]) {
                if (plan[key] !== undefined)
                    breakdown.push({ label: name, value: `${format(plan[key])} tokens` });
            }
            if (plan.CycleCredits !== undefined && plan.CycleCredits !== plan.TotalCredits)
                breakdown.push({ label: zh ? '单周期额度' : 'Quota per cycle', value: credits(plan.CycleCredits) });
            if (plan.TotalCycles > 1)
                for (const [key, name] of [['TotalCycles', zh ? '总周期数' : 'Total cycles'], ['CurrentCycle', zh ? '当前周期' : 'Current cycle'], ['RemainCycles', zh ? '剩余周期数' : 'Remaining cycles']]) {
                    if (plan[key] !== undefined)
                        breakdown.push({ label: name, value: format(plan[key]) });
                }
            for (const [key, name] of [['StartTime', zh ? '套餐生效' : 'Plan starts'], ['ExpireTime', zh ? '套餐到期' : 'Plan expires']]) {
                if (plan[key])
                    breakdown.push({ label: name, value: date(plan[key]) });
            }
            if (plan.AutoRenewFlag !== undefined)
                breakdown.push({ label: zh ? '自动续费' : 'Auto-renew', value: plan.AutoRenewFlag ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off') });
            lines.push({ label, compactLabel: product === 'personal' ? (zh ? '通用' : 'General') : 'Hy', progress, breakdown,
                value: available ? (progress === undefined ? credits(remaining) : `${Number((progress * 100).toFixed(2))}%`)
                    : cycleEnded && !ended && plan.status === 'active' ? (zh ? '周期已结束，请刷新' : 'Period ended; refresh to check') : state,
                description: plan.PeriodEndDate ? `${zh ? '周期结束' : 'Period ends'}: ${date(plan.PeriodEndDate)}` : undefined });
        }
    if (data.kind === 'plan' && personalProducts.every((product) => data[product]?.data?.status === 'active'))
        detailGroups.push({
            summary: zh ? '套餐抵扣顺序' : 'Plan deduction order',
            text: zh ? '同一模型被两种套餐支持时，腾讯优先抵扣本计费周期内较早到期的套餐包。'
                : 'For models supported by both plans, Tencent first debits the package that expires earlier in the current billing cycle.'
        });
    if (data.enterprise) {
        const label = zh ? '企业版 Token Plan' : 'Enterprise Token Plan';
        const info = data.enterprise.data;
        const issues: string[] = info?.errors ?? [data.enterprise.error];
        for (const code of issues) failures.push(`${label}: ${errors[zh ? 'zh' : 'en'][code]}`);
        if (info && !info.plans.length && !issues.length)
            detailGroups.push({ summary: label, text: zh ? '状态: 未购买' : 'Status: Not purchased' });
        info?.plans.forEach((plan: EnterprisePlan, index: number) => lines.push(enterpriseLine(plan, index, language, now)));
    }
    const scope = zh ? '统计范围为查询凭据对应的云账户。' : 'Figures cover the cloud account identified by the query credentials. ';
    const region = data.region === 'ap-singapore' ? (zh ? '新加坡' : 'Singapore') : (zh ? '广州' : 'Guangzhou');
    let details = '';
    if (data.kind === 'plan') {
        const plans = data.enterprise ? (zh ? '个人版通用、Hy 和企业版套餐' : 'personal General, Hy and enterprise plans')
            : (zh ? '个人版通用和 Hy 套餐' : 'personal General and Hy plans');
        details = zh ? `查询${region}${plans}，未与当前模型 API Key 核对。` : `${region} ${plans}, not matched to the current model API key.`;
    } else if (data.kind === 'usage') {
        details = zh ? '余额不含 Token Plan 套餐额度，用量仅含所选地域的普通 TokenHub API，不是当前模型密钥或对话的用量。'
            : 'Balance excludes Token Plan quota. Usage covers ordinary TokenHub API calls in the selected region, not the current model key or conversation.';
    } else {
        details = zh ? '仅查询云账户余额，不含 Coding Plan 套餐额度。' : 'Account balance only. Coding Plan quota is excluded.';
    }
    detailGroups.unshift({ summary: zh ? '查询范围' : 'Query scope', text: scope + details });
    return { lines, detailGroups, ...(failures.length ? { error: failures.join('\n') } : {}) };
}
export { query, parse, monthStart, errors };
