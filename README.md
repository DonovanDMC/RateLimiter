# @yiffy/ratelimiter

A client for [envoyproxy/ratelimit](https://github.com/envoyproxy/ratelimit). It asks the service whether a request can go out yet, and doesn't send anything itself. The limits live in the service's config, so every app sharing one doesn't need to know what they are.

## Installation

```bash
pnpm add @yiffy/ratelimiter
```

## Usage

```ts
import RateLimiter from "@yiffy/ratelimiter";

const limiter = new RateLimiter({ url: "http://ratelimit.local" });

// waits until it's allowed, then runs it
const res = await limiter.run("https://e621.net/posts.json", () => fetch("https://e621.net/posts.json"));

// or on its own
await limiter.wait("e621.net");

// or just ask, an allowed check counts as the request
const { allowed, remaining, retryAfter } = await limiter.check("e621.net");
```

A url or hostname is checked as `{ host: <hostname> }`. Anything else can be checked with descriptors, in the order they're nested in the service's config:

```ts
await limiter.check({ host: "e621.net", user: "123" });
// several at once, allowed only if every one is
await limiter.check([{ host: "e621.net" }, { host: "e621.net", window: "second" }]);
```

`wait` and `run` take an `AbortSignal` as their last argument.

### Options

| Option | Default | |
|---|---|---|
| `url` | | The service's http port |
| `domain` | `outbound` | The domain the limits are under in the service's config |
| `timeout` | `5000` | How long to wait for the service, in ms |
| `failOpen` | `false` | Let requests go when the service can't be reached, instead of throwing a `RateLimiterError` |

### Waiting

The service only says how long is left in whole seconds, so for second, minute, hour and day limits the wait is worked out from the window instead. Those line up with the unix epoch, a per second limit resets on every whole second. Everything else waits for what the service says.

## License

MIT
