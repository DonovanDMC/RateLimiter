import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

import RateLimiter, { RateLimiterError } from "../lib/index.ts";

interface Reply { body?: unknown; status: number }

let server: Server, url: string, bodies: Array<unknown>, replies: Array<Reply>;

before(async () => {
    server = createServer((req, res) => {
        let data = "";
        req.on("data", (chunk: Buffer) => data += chunk.toString());
        req.on("end", () => {
            bodies.push(JSON.parse(data));
            const { body = {}, status } = replies.shift() ?? { status: 200 };
            res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
        });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address === "object");
    url = `http://127.0.0.1:${address.port}`;
});
after(() => server.close());
beforeEach(() => {
    bodies = [];
    replies = [];
});

const over = (unit: string, durationUntilReset = "1s"): Reply => ({ status: 429, body: { overallCode: "OVER_LIMIT", statuses: [{ code: "OVER_LIMIT", currentLimit: { requestsPerUnit: 1, unit }, durationUntilReset }] } });

void describe("RateLimiter", () => {
    void it("checks a url as its host", async () => {
        await new RateLimiter({ url }).check("https://e621.net/posts.json?limit=1");
        assert.deepEqual(bodies, [{ domain: "outbound", descriptors: [{ entries: [{ key: "host", value: "e621.net" }] }] }]);
    });

    void it("checks a hostname, a descriptor, or several", async () => {
        const limiter = new RateLimiter({ url, domain: "other" });
        await limiter.check("e621.net");
        await limiter.check([{ host: "e621.net" }, { host: "e621.net", window: "second" }]);
        assert.deepEqual(bodies, [
            { domain: "other", descriptors: [{ entries: [{ key: "host", value: "e621.net" }] }] },
            { domain: "other", descriptors: [{ entries: [{ key: "host", value: "e621.net" }] }, { entries: [{ key: "host", value: "e621.net" }, { key: "window", value: "second" }] }] },
        ]);
    });

    void it("says what's left when allowed", async () => {
        replies.push({ status: 200, body: { overallCode: "OK", statuses: [{ code: "OK", currentLimit: { requestsPerUnit: 2, unit: "SECOND" }, limitRemaining: 1 }] } });
        assert.deepEqual(await new RateLimiter({ url }).check("e621.net"), { allowed: true, remaining: 1, retryAfter: 0 });
    });

    void it("says nothing's left for hosts without a limit", async () => {
        replies.push({ status: 200, body: { overallCode: "OK", statuses: [{ code: "OK" }] } });
        assert.deepEqual(await new RateLimiter({ url }).check("example.com"), { allowed: true, remaining: null, retryAfter: 0 });
    });

    void it("waits until the next window when over", async () => {
        replies.push(over("SECOND"));
        const { allowed, remaining, retryAfter } = await new RateLimiter({ url }).check("e621.net");
        assert.equal(allowed, false);
        assert.equal(remaining, 0);
        assert(retryAfter > 0 && retryAfter <= 1005, String(retryAfter));
    });

    void it("uses durationUntilReset for units it can't line up", async () => {
        replies.push(over("WEEK", "3600.5s"));
        assert.equal((await new RateLimiter({ url }).check("e621.net")).retryAfter, 3_600_500);
    });

    void it("checks again until it's allowed", async () => {
        replies.push(over("SECOND"), over("SECOND"));
        const start = Date.now();
        assert.equal(await new RateLimiter({ url }).run("e621.net", () => "ran"), "ran");
        assert.equal(bodies.length, 3);
        assert(Date.now() - start >= 1000);
    });

    void it("stops waiting when aborted", async () => {
        replies.push(over("MINUTE"));
        await assert.rejects(new RateLimiter({ url }).wait("e621.net", AbortSignal.timeout(50)), { name: "TimeoutError" });
    });

    void it("throws when the service fails", async () => {
        replies.push({ status: 500, body: "oops" });
        await assert.rejects(new RateLimiter({ url }).check("e621.net"), RateLimiterError);
        await assert.rejects(new RateLimiter({ url: "http://127.0.0.1:1" }).check("e621.net"), RateLimiterError);
    });

    void it("allows everything when the service fails, with failOpen", async () => {
        replies.push({ status: 500 });
        assert.deepEqual(await new RateLimiter({ url, failOpen: true }).check("e621.net"), { allowed: true, remaining: null, retryAfter: 0 });
        assert.deepEqual(await new RateLimiter({ url: "http://127.0.0.1:1", failOpen: true }).check("e621.net"), { allowed: true, remaining: null, retryAfter: 0 });
    });
});
