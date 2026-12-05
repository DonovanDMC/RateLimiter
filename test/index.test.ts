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
            const { body = {}, status } = replies.shift() ?? { status: 200, body: { allowed: true, retryAfter: 0, limit: null } };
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

const LIMIT = { rate: 2, burst: 1 };
const over = (retryAfter: number): Reply => ({ status: 429, body: { allowed: false, retryAfter, limit: LIMIT } });

void describe("RateLimiter", () => {
    void it("checks a url as its host, saying who's asking", async () => {
        await new RateLimiter({ url, source: "tests" }).check("https://e621.net/posts.json?limit=1");
        await new RateLimiter({ url }).check(new URL("https://e926.net/"));
        assert.deepEqual(bodies, [{ host: "e621.net", source: "tests" }, { host: "e926.net" }]);
    });

    void it("checks a hostname", async () => {
        await new RateLimiter({ url }).check("e621.net");
        assert.deepEqual(bodies, [{ host: "e621.net" }]);
    });

    void it("passes on the limit when allowed", async () => {
        replies.push({ status: 200, body: { allowed: true, retryAfter: 0, limit: LIMIT } });
        assert.deepEqual(await new RateLimiter({ url }).check("e621.net"), { allowed: true, limit: LIMIT, retryAfter: 0 });
    });

    void it("hosts without a limit have none", async () => {
        replies.push({ status: 200, body: { allowed: true, retryAfter: 0, limit: null } });
        assert.deepEqual(await new RateLimiter({ url }).check("example.com"), { allowed: true, limit: null, retryAfter: 0 });
    });

    void it("says how long to wait when it can't go", async () => {
        replies.push(over(420));
        assert.deepEqual(await new RateLimiter({ url }).check("e621.net"), { allowed: false, limit: LIMIT, retryAfter: 420 });
    });

    void it("checks again after waiting until it's allowed", async () => {
        replies.push(over(150), over(150));
        const start = Date.now();
        assert.equal(await new RateLimiter({ url }).run("e621.net", () => "ran"), "ran");
        assert.equal(bodies.length, 3);
        assert(Date.now() - start >= 300);
    });

    void it("waits a second when a refusal doesn't say how long", async () => {
        replies.push({ status: 429, body: "nope" });
        assert.deepEqual(await new RateLimiter({ url }).check("e621.net"), { allowed: false, limit: null, retryAfter: 1000 });
    });

    void it("stops waiting when aborted", async () => {
        replies.push(over(60_000));
        await assert.rejects(new RateLimiter({ url }).wait("e621.net", AbortSignal.timeout(50)), { name: "TimeoutError" });
    });

    void it("throws when the service fails", async () => {
        replies.push({ status: 503, body: { error: "redis is unavailable" } });
        await assert.rejects(new RateLimiter({ url }).check("e621.net"), RateLimiterError);
        await assert.rejects(new RateLimiter({ url: "http://127.0.0.1:1" }).check("e621.net"), RateLimiterError);
    });

    void it("allows everything when the service fails, with failOpen", async () => {
        replies.push({ status: 503 });
        assert.deepEqual(await new RateLimiter({ url, failOpen: true }).check("e621.net"), { allowed: true, limit: null, retryAfter: 0 });
        assert.deepEqual(await new RateLimiter({ url: "http://127.0.0.1:1", failOpen: true }).check("e621.net"), { allowed: true, limit: null, retryAfter: 0 });
    });
});
