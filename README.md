# @yiffy/ratelimiter

A client for a shared rate limit service. It asks the service whether a request to a host can go out yet, and doesn't send anything itself. The limits live in the service's config, so every app sharing one doesn't need to know what they are, and each says who it is so the service can show who's using a limit.

The service is in [DonovanDMC/ServerConfig](https://github.com/DonovanDMC/ServerConfig) under `stacks/ratelimit`. Its API is one call:

```
POST /check  {"host": "e621.net", "source": "my-app"}
200 {"allowed": true,  "retryAfter": 0,   "limit": {"rate": 2, "burst": 1}}
429 {"allowed": false, "retryAfter": 420, "limit": {"rate": 2, "burst": 1}}
```

## Installation

```bash
pnpm add @yiffy/ratelimiter
```

## Usage

```ts
import RateLimiter from "@yiffy/ratelimiter";

const limiter = new RateLimiter({ url: "http://ratelimit.local", source: "my-app" });

// waits until it's allowed, then runs it
const res = await limiter.run("https://e621.net/posts.json", () => fetch("https://e621.net/posts.json"));

// or on its own
await limiter.wait("e621.net");

// or just ask, an allowed check counts as the request
const { allowed, retryAfter, limit } = await limiter.check("e621.net");
```

A url is checked as its hostname. Hosts the service has no limit for are always allowed, with `limit: null`.

`wait` and `run` take an `AbortSignal` as their last argument.

### Options

| Option | Default | |
|---|---|---|
| `url` | | The service's url |
| `source` | *(none)* | Who's asking, shown on the service's status. Shows as `unknown` without it |
| `timeout` | `5000` | How long to wait for the service, in ms |
| `failOpen` | `false` | Let requests go when the service can't be reached, instead of throwing a `RateLimiterError` |

## License

MIT
