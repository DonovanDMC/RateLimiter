import { setTimeout as sleep } from "node:timers/promises";

/** A url is checked as its hostname */
export type Target = string | URL;

export interface RateLimiterOptions {
    /** Let requests go when the service can't be reached, instead of throwing */
    failOpen?: boolean;
    /** Who's asking, shown on the service's status so it's clear who's using a limit */
    source?: string;
    /** How long to wait for the service, in ms */
    timeout?: number;
    /** The service's url, like http://ratelimit.local */
    url: string;
}

export interface Limit {
    /** How many can go at once after a quiet spell */
    burst: number;
    /** Requests a second */
    rate: number;
}

export interface Check {
    allowed: boolean;
    /** The host's limit, null when it isn't limited */
    limit: Limit | null;
    /** How long until it can go in ms, 0 when allowed */
    retryAfter: number;
}

export class RateLimiterError extends Error {
    override name = "RateLimiterError";
}

const hostOf = (target: Target): string => target instanceof URL ? target.hostname : URL.canParse(target) ? new URL(target).hostname : target;

export default class RateLimiter {
    failOpen: boolean;
    source: string | undefined;
    timeout: number;
    url: string;
    constructor({ failOpen = false, source, timeout = 5000, url }: RateLimiterOptions) {
        this.failOpen = failOpen;
        this.source = source;
        this.timeout = timeout;
        this.url = new URL("/check", url).href;
    }

    /** Whether a request can go now. An allowed check counts as the request */
    async check(target: Target): Promise<Check> {
        let res: Response;
        try {
            res = await fetch(this.url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ host: hostOf(target), source: this.source }),
                signal: AbortSignal.timeout(this.timeout),
            });
        } catch (err) {
            if (this.failOpen) return { allowed: true, limit: null, retryAfter: 0 };
            throw new RateLimiterError(`couldn't reach ${this.url}: ${String(err)}`, { cause: err });
        }

        if (res.status !== 200 && res.status !== 429) {
            if (this.failOpen) return { allowed: true, limit: null, retryAfter: 0 };
            throw new RateLimiterError(`${this.url} returned ${res.status}: ${await res.text()}`);
        }
        const { limit = null, retryAfter } = await res.json().catch(() => ({})) as Partial<Check>;
        if (res.status === 200) return { allowed: true, limit, retryAfter: 0 };
        // a second if it didn't say, so a bad reply can't make wait() spin
        return { allowed: false, limit, retryAfter: typeof retryAfter === "number" && retryAfter > 0 ? retryAfter : 1000 };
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
