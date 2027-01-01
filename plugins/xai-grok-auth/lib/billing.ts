/**
 * SuperGrok subscription quota from the official Grok CLI billing proxy.
 *
 * creditUsagePercent is USED (0–100), same field the Grok CLI and dsh-grok-kit
 * display. Alma's account quota percentage is remaining, so this module
 * converts it. Rate-limit headers on api.x.ai are a different number and
 * must not be stored here.
 */

import type { XaiQuota } from './types';

export const GROK_BILLING_URL = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';

export interface SubscriptionQuota {
    quota: XaiQuota;
    usedPercent: number;
    remainingPercent: number;
    period: string;
    resetTime: string;
}

function periodLabel(type: string): string {
    if (type.includes('WEEK')) return '本周';
    if (type.includes('MONTH')) return '本月';
    return '套餐';
}

function parseReset(raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function quotaFromBillingBody(body: unknown, now = Date.now()): SubscriptionQuota | null {
    if (!body || typeof body !== 'object') return null;
    const config = (body as { config?: unknown }).config ?? body;
    if (!config || typeof config !== 'object') return null;
    const record = config as {
        creditUsagePercent?: unknown;
        currentPeriod?: { type?: unknown; end?: unknown };
        billingPeriodEnd?: unknown;
    };
    const used = record.creditUsagePercent;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return null;
    const period = typeof record.currentPeriod?.type === 'string' ? record.currentPeriod.type : '';
    const resetTime = parseReset(record.currentPeriod?.end) ?? parseReset(record.billingPeriodEnd);
    if (!resetTime) return null;
    const remaining = Math.max(0, Math.min(100, Math.round(100 - used)));
    return {
        usedPercent: used,
        remainingPercent: remaining,
        period,
        resetTime,
        quota: {
            models: [{ name: periodLabel(period), percentage: remaining, resetTime }],
            lastUpdated: now,
            rateLimitReached: remaining <= 0,
        },
    };
}

export async function fetchSubscriptionQuota(accessToken: string): Promise<SubscriptionQuota> {
    const response = await globalThis.fetch(GROK_BILLING_URL, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'x-xai-token-auth': 'xai-grok-cli',
            'x-grok-client-version': '1.0.13',
            Accept: 'application/json',
        },
    });
    if (!response.ok) {
        throw new Error(`Grok billing ${response.status}`);
    }
    const parsed = quotaFromBillingBody(await response.json());
    if (!parsed) throw new Error('Grok billing response had no usage percent');
    return parsed;
}
