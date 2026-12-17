import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetJWKSCacheForTests, verifyAccessJWT } from "../functions/_lib/access.js";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-tag";
const NOW_MS = 1_800_000_000_000;
const NOW_S = NOW_MS / 1000;

const b64url = (bytes) => {
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlJson = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));

let pair, jwk;
async function setup() {
  pair ??= await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  jwk ??= { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
}
async function token({ header = { alg: "RS256", kid: "k1" }, payload }) {
  await setup();
  const h = b64urlJson(header), p = b64urlJson(payload);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}
const okPayload = (over = {}) => ({ email: "e@x.com", aud: AUD, exp: NOW_S + 100, ...over });
const fetcher = () => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ keys: [jwk] }) }));
const opts = (fetchImpl, over = {}) => ({ teamDomain: TEAM, aud: AUD, fetchImpl, now: NOW_MS, ...over });

beforeEach(() => resetJWKSCacheForTests());

describe("token shape", () => {
  it("rejects tokens that aren't exactly three parts, before any network call", async () => {
    const f = fetcher();
    for (const t of ["", "a.b", "a.b.c.d"]) await expect(verifyAccessJWT(t, opts(f))).rejects.toThrow("malformed token");
    expect(f).not.toHaveBeenCalled();
  });
  it("rejects non-RS256 algorithms before fetching keys", async () => {
    const f = fetcher();
    const t = await token({ header: { alg: "HS256", kid: "k1" }, payload: okPayload() });
    await expect(verifyAccessJWT(t, opts(f))).rejects.toThrow("unsupported alg");
    const none = await token({ header: { kid: "k1" }, payload: okPayload() });
    await expect(verifyAccessJWT(none, opts(f))).rejects.toThrow("unsupported alg");
    expect(f).not.toHaveBeenCalled();
  });
  it("decodes base64url payloads that need padding and url-safe characters", async () => {
    // A name with non-ASCII chars produces '-'/'_' style base64url and varied lengths.
    for (const email of ["a@x.com", "ab@x.com", "abc@x.com", "ÿÿÿ~~~???>>>@x.com"]) {
      const t = await token({ payload: okPayload({ email }) });
      await expect(verifyAccessJWT(t, opts(fetcher()))).resolves.toBe(email);
    }
  });
});

describe("JWKS fetching", () => {
  it("fetches the team's certs URL", async () => {
    const f = fetcher();
    await verifyAccessJWT(await token({ payload: okPayload() }), opts(f));
    expect(f).toHaveBeenCalledWith(`https://${TEAM}/cdn-cgi/access/certs`);
  });
  it("surfaces the HTTP status when the fetch fails", async () => {
    const f = vi.fn(async () => ({ ok: false, status: 503 }));
    await expect(verifyAccessJWT(await token({ payload: okPayload() }), opts(f))).rejects.toThrow("JWKS fetch failed: 503");
  });
  it("does not cache a failed fetch", async () => {
    const t = await token({ payload: okPayload() });
    await expect(verifyAccessJWT(t, opts(vi.fn(async () => ({ ok: false, status: 500 }))))).rejects.toThrow();
    const f = fetcher();
    await expect(verifyAccessJWT(t, opts(f))).resolves.toBe("e@x.com");
    expect(f).toHaveBeenCalledTimes(1);
  });
  // getJWKS reads Date.now() itself (the `now` option only drives exp checks),
  // so the TTL is exercised with a faked system clock.
  describe("cache TTL", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW_MS); });
    afterEach(() => vi.useRealTimers());
    const at = (ms) => vi.setSystemTime(NOW_MS + ms);
    const HOUR = 60 * 60 * 1000;
    it("serves from cache up to the last millisecond of the hour, refetches from exactly one hour", async () => {
      const t = await token({ payload: okPayload({ exp: NOW_S + 10_000 }) });
      const f = fetcher();
      await verifyAccessJWT(t, opts(f));
      expect(f).toHaveBeenCalledTimes(1);
      at(HOUR - 1);
      await verifyAccessJWT(t, opts(f));
      expect(f).toHaveBeenCalledTimes(1);
      at(HOUR);
      await verifyAccessJWT(t, opts(f));
      expect(f).toHaveBeenCalledTimes(2);
    });
    it("a refetch restarts the clock", async () => {
      const t = await token({ payload: okPayload({ exp: NOW_S + 10_000 }) });
      const f = fetcher();
      await verifyAccessJWT(t, opts(f));
      at(HOUR + 5);
      await verifyAccessJWT(t, opts(f));
      at(HOUR + 5 + HOUR - 1);
      await verifyAccessJWT(t, opts(f));
      expect(f).toHaveBeenCalledTimes(2);
    });
  });
  it("does not reuse another team's cached keys", async () => {
    const t = await token({ payload: okPayload() });
    const f = fetcher();
    await verifyAccessJWT(t, opts(f));
    await verifyAccessJWT(t, opts(f, { teamDomain: "other.cloudflareaccess.com" }));
    expect(f).toHaveBeenCalledTimes(2);
    expect(f).toHaveBeenLastCalledWith("https://other.cloudflareaccess.com/cdn-cgi/access/certs");
  });
  it("resetJWKSCacheForTests clears the cache", async () => {
    const t = await token({ payload: okPayload() });
    const f = fetcher();
    await verifyAccessJWT(t, opts(f));
    resetJWKSCacheForTests();
    await verifyAccessJWT(t, opts(f));
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("key and signature", () => {
  it("rejects an unknown key id", async () => {
    const t = await token({ header: { alg: "RS256", kid: "nope" }, payload: okPayload() });
    await expect(verifyAccessJWT(t, opts(fetcher()))).rejects.toThrow("unknown key id");
  });
  it("rejects a tampered payload", async () => {
    const t = await token({ payload: okPayload() });
    const [h, , s] = t.split(".");
    const forged = `${h}.${b64urlJson(okPayload({ email: "evil@x.com" }))}.${s}`;
    await expect(verifyAccessJWT(forged, opts(fetcher()))).rejects.toThrow("bad signature");
  });
  it("rejects a signature from a different key", async () => {
    await setup();
    const other = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const h = b64urlJson({ alg: "RS256", kid: "k1" }), p = b64urlJson(okPayload());
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", other.privateKey, new TextEncoder().encode(`${h}.${p}`));
    await expect(verifyAccessJWT(`${h}.${p}.${b64url(new Uint8Array(sig))}`, opts(fetcher()))).rejects.toThrow("bad signature");
  });
});

describe("claims", () => {
  it("accepts a token expiring this very second and rejects one expired a second ago", async () => {
    await expect(verifyAccessJWT(await token({ payload: okPayload({ exp: NOW_S }) }), opts(fetcher()))).resolves.toBe("e@x.com");
    await expect(verifyAccessJWT(await token({ payload: okPayload({ exp: NOW_S - 1 }) }), opts(fetcher()))).rejects.toThrow("expired");
  });
  it("floors fractional now to whole seconds", async () => {
    const t = await token({ payload: okPayload({ exp: NOW_S }) });
    await expect(verifyAccessJWT(t, opts(fetcher(), { now: NOW_MS + 999 }))).resolves.toBe("e@x.com");
  });
  it("only enforces exp when it is a number", async () => {
    const t = await token({ payload: okPayload({ exp: undefined }) });
    await expect(verifyAccessJWT(t, opts(fetcher()))).resolves.toBe("e@x.com");
    const s = await token({ payload: okPayload({ exp: "1" }) });
    await expect(verifyAccessJWT(s, opts(fetcher()))).resolves.toBe("e@x.com");
  });
  it("accepts aud as a string or as an array containing ours; rejects otherwise", async () => {
    await expect(verifyAccessJWT(await token({ payload: okPayload({ aud: [ "other", AUD] }) }), opts(fetcher()))).resolves.toBe("e@x.com");
    await expect(verifyAccessJWT(await token({ payload: okPayload({ aud: ["other"] }) }), opts(fetcher()))).rejects.toThrow("aud mismatch");
    await expect(verifyAccessJWT(await token({ payload: okPayload({ aud: "other" }) }), opts(fetcher()))).rejects.toThrow("aud mismatch");
    await expect(verifyAccessJWT(await token({ payload: okPayload({ aud: undefined }) }), opts(fetcher()))).rejects.toThrow("aud mismatch");
  });
  it("requires an email claim", async () => {
    await expect(verifyAccessJWT(await token({ payload: okPayload({ email: "" }) }), opts(fetcher()))).rejects.toThrow("missing email claim");
    await expect(verifyAccessJWT(await token({ payload: okPayload({ email: undefined }) }), opts(fetcher()))).rejects.toThrow("missing email claim");
  });
  it("uses the real clock when now isn't passed", async () => {
    const t = await token({ payload: okPayload({ exp: Math.floor(Date.now() / 1000) + 60 }) });
    await expect(verifyAccessJWT(t, { teamDomain: TEAM, aud: AUD, fetchImpl: fetcher() })).resolves.toBe("e@x.com");
    const old = await token({ payload: okPayload({ exp: Math.floor(Date.now() / 1000) - 60 }) });
    await expect(verifyAccessJWT(old, { teamDomain: TEAM, aud: AUD, fetchImpl: fetcher() })).rejects.toThrow("expired");
  });
});
