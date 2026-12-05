import { setTimeout as sleep } from "node:timers/promises";

/** One descriptor, its keys in the order they're nested in the service's config, like { host: "e621.net" } */
export type Descriptor = Record<string, string>;
/** A url or hostname is checked as { host: <hostname> } */
export type Target = string | URL | Descriptor | Array<Descriptor>;

export interface RateLimiterOptions {
    /** The domain the limits are under in the service's config */
    domain?: string;
    /** Let requests go when the service can't be reached, instead of throwing */
    failOpen?: boolean;
    /** How long to wait for the service, in ms */
    timeout?: number;
    /** The service's http url, like http://ratelimit.local */
    url: string;
}

export interface Check {
    allowed: boolean;
    /** What's left in the current window, null when nothing limits it */
    remaining: number | null;
    /** How long until it's worth checking again in ms, 0 when allowed */
    retryAfter: number;
}

interface Status {
    code: "OK" | "OVER_LIMIT" | "UNKNOWN";
    currentLimit?: { requestsPerUnit: number; unit: string };
    durationUntilReset?: string;
    limitRemaining?: number;
}

export class RateLimiterError extends Error {
    override name = "RateLimiterError";
}

// windows line up with the unix epoch, so these can say exactly when the next one starts. the service only gives whole seconds
const UNITS: Record<string, number> = { SECOND: 1000, MINUTE: 60_000, HOUR: 3_600_000, DAY: 86_400_000 };
// a little past the edge, so a slightly slow clock here doesn't land in the old window
const MARGIN = 5;

function descriptorsOf(target: Target): Array<Descriptor> {
    if (Array.isArray(target)) return target;
    if (target instanceof URL) return [{ host: target.hostname }];
    if (typeof target === "string") return [{ host: URL.canParse(target) ? new URL(target).hostname : target }];
    return [target];
}

function waitFor(status: Status, now: number): number {
    const unit = status.currentLimit && UNITS[status.currentLimit.unit];
    if (unit) return unit - (now % unit) + MARGIN;
    const seconds = Number.parseFloat(status.durationUntilReset ?? "");
    return Number.isNaN(seconds) ? 1000 : Math.ceil(seconds * 1000);
}

export default class RateLimiter {
    domain: string;
    failOpen: boolean;
    timeout: number;
    url: string;
    constructor({ domain = "outbound", failOpen = false, timeout = 5000, url }: RateLimiterOptions) {
        this.domain = domain;
        this.failOpen = failOpen;
        this.timeout = timeout;
        this.url = new URL("/json", url).href;
    }

    /** Whether a request can go now. An allowed check counts as the request */
    async check(target: Target): Promise<Check> {
        let res: Response;
        try {
            res = await fetch(this.url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ domain: this.domain, descriptors: descriptorsOf(target).map(d => ({ entries: Object.entries(d).map(([key, value]) => ({ key, value })) })) }),
                signal: AbortSignal.timeout(this.timeout),
            });
        } catch (err) {
            if (this.failOpen) return { allowed: true, remaining: null, retryAfter: 0 };
            throw new RateLimiterError(`couldn't reach ${this.url}: ${String(err)}`, { cause: err });
        }

        if (res.status !== 200 && res.status !== 429) {
            if (this.failOpen) return { allowed: true, remaining: null, retryAfter: 0 };
            throw new RateLimiterError(`${this.url} returned ${res.status}: ${await res.text()}`);
        }

        const { statuses = [] } = await res.json() as { statuses?: Array<Status> };
        const limited = statuses.filter(status => status.currentLimit);
        const remaining = limited.length === 0 ? null : Math.min(...limited.map(status => status.limitRemaining ?? 0));
        if (res.status === 200) return { allowed: true, remaining, retryAfter: 0 };

        const now = Date.now();
        return { allowed: false, remaining, retryAfter: Math.max(...statuses.filter(status => status.code === "OVER_LIMIT").map(status => waitFor(status, now))) };
    }

    /** Check and wait until it's allowed, then run fn */
    async run<T>(target: Target, fn: () => T | Promise<T>, signal?: AbortSignal): Promise<T> {
        await this.wait(target, signal);
        return fn();
    }

    /** Check until it's allowed. That last check counts as the request, so make it straight after */
    async wait(target: Target, signal?: AbortSignal): Promise<void> {
        for (;;) {
            signal?.throwIfAborted();
            const { allowed, retryAfter } = await this.check(target);
            if (allowed) return;
            // node's own AbortError otherwise, rather than what the signal was aborted with
            await sleep(retryAfter, undefined, { signal }).catch((err: unknown) => {
                throw signal?.aborted ? signal.reason : err;
            });
        }
    }
}
