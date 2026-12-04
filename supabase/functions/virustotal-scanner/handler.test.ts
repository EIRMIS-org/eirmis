import { describe, expect, it, vi } from "vitest";
import { verifyHmacSignature } from "../html-scan-callback/handler.ts";
import {
  createVirusTotalScannerHandler,
  type VirusTotalScannerDeps,
} from "./handler.ts";

const SCAN_ID = "11111111-1111-4111-8111-111111111111";
const API_KEY = "test-scanner-api-key";
const CALLBACK_URL = "https://example.supabase.co/functions/v1/html-scan-callback";
const WEBHOOK_SECRET = "test-webhook-secret-32bytes";
const VT_API_KEY = "vt-test-api-key";

function makeDeps(
  overrides: Partial<VirusTotalScannerDeps> = {},
): VirusTotalScannerDeps {
  return {
    scannerApiKey: API_KEY,
    scannerCallbackUrl: CALLBACK_URL,
    scannerWebhookSecret: WEBHOOK_SECRET,
    virusTotalApiKey: VT_API_KEY,
    fetchImpl: vi.fn(),
    sleep: vi.fn().mockResolvedValue(undefined),
    waitUntil: (promise) => {
      void promise;
    },
    ...overrides,
  };
}

function makeUploadRequest(
  opts: {
    method?: string;
    authHeader?: string | null;
    scanId?: string | null;
    callbackUrl?: string | null;
    html?: string | null;
  } = {},
): Request {
  const method = opts.method ?? "POST";
  const headers = new Headers();
  if (opts.authHeader !== null) {
    headers.set("Authorization", opts.authHeader ?? `Bearer ${API_KEY}`);
  }

  if (method !== "POST") {
    return new Request("https://example.supabase.co/functions/v1/virustotal-scanner", {
      method,
      headers,
    });
  }

  const form = new FormData();
  if (opts.scanId !== null) {
    form.set("scan_id", opts.scanId ?? SCAN_ID);
  }
  if (opts.callbackUrl !== null) {
    form.set("callback_url", opts.callbackUrl ?? CALLBACK_URL);
  }
  if (opts.html !== null) {
    const file = new File([opts.html ?? "<!doctype html><html><body>Hi</body></html>"], `${SCAN_ID}.html`, {
      type: "text/html",
    });
    form.set("file", file, `${SCAN_ID}.html`);
  }

  return new Request("https://example.supabase.co/functions/v1/virustotal-scanner", {
    method: "POST",
    headers,
    body: form,
  });
}

describe("virustotal-scanner handler", () => {
  it("fails closed with 500 when required secrets are missing", async () => {
    const handler = createVirusTotalScannerHandler(
      makeDeps({ virusTotalApiKey: undefined }),
    );
    const res = await handler(makeUploadRequest());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("FUNCTION_NOT_CONFIGURED");
  });

  it("rejects non-POST methods with 405 and handles OPTIONS preflight", async () => {
    const handler = createVirusTotalScannerHandler(makeDeps());
    const optRes = await handler(makeUploadRequest({ method: "OPTIONS" }));
    expect(optRes.status).toBe(200);

    const getRes = await handler(makeUploadRequest({ method: "GET" }));
    expect(getRes.status).toBe(405);
  });

  it("rejects missing or invalid Bearer SCANNER_API_KEY with 401", async () => {
    const handler = createVirusTotalScannerHandler(makeDeps());

    const noAuth = await handler(makeUploadRequest({ authHeader: null }));
    expect(noAuth.status).toBe(401);

    const badAuth = await handler(makeUploadRequest({ authHeader: "Bearer wrong-key" }));
    expect(badAuth.status).toBe(401);
  });

  it("rejects invalid scan_id, missing file, or mismatched callback_url (SSRF guard) with 400", async () => {
    const handler = createVirusTotalScannerHandler(makeDeps());

    const badScanId = await handler(makeUploadRequest({ scanId: "not-a-uuid" }));
    expect(badScanId.status).toBe(400);

    const missingFile = await handler(makeUploadRequest({ html: null }));
    expect(missingFile.status).toBe(400);

    const ssrfCallback = await handler(
      makeUploadRequest({ callbackUrl: "https://evil.example.com/steal" }),
    );
    expect(ssrfCallback.status).toBe(400);
    const ssrfBody = await ssrfCallback.json();
    expect(ssrfBody.code).toBe("INVALID_CALLBACK_URL");
  });

  it("returns 202 and posts HMAC-signed passed callback on SHA-256 fast-path clean verdict", async () => {
    const backgroundTasks: Promise<unknown>[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://www.virustotal.com/api/v3/files/")) {
        expect(new Headers(init?.headers).get("x-apikey")).toBe(VT_API_KEY);
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                last_analysis_stats: {
                  harmless: 10,
                  undetected: 55,
                  malicious: 0,
                  suspicious: 0,
                },
                last_analysis_results: {},
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === CALLBACK_URL) {
        return new Response(JSON.stringify({ processed: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const handler = createVirusTotalScannerHandler(
      makeDeps({
        fetchImpl: fetchMock as unknown as typeof fetch,
        waitUntil: (p) => {
          backgroundTasks.push(p);
        },
      }),
    );

    const res = await handler(makeUploadRequest());
    expect(res.status).toBe(202);
    expect(backgroundTasks).toHaveLength(1);
    await Promise.all(backgroundTasks);

    const callbackCall = fetchMock.mock.calls.find(
      ([u]) => u.toString() === CALLBACK_URL,
    );
    expect(callbackCall).toBeDefined();
    const [, callbackInit] = callbackCall!;
    const rawBody = String(callbackInit?.body ?? "");
    const signature = new Headers(callbackInit?.headers).get("x-scanner-signature") ?? "";
    expect(signature.startsWith("sha256=")).toBe(true);
    expect(await verifyHmacSignature(rawBody, signature, WEBHOOK_SECRET)).toBe(true);

    const parsed = JSON.parse(rawBody);
    expect(parsed).toEqual({
      scan_id: SCAN_ID,
      status: "passed",
      result: "clean",
      threats_detected: [],
      notes: null,
    });
  });

  it("posts failed malicious callback when VirusTotal flags malicious or suspicious engines", async () => {
    const backgroundTasks: Promise<unknown>[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://www.virustotal.com/api/v3/files/")) {
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                last_analysis_stats: {
                  harmless: 10,
                  undetected: 50,
                  malicious: 1,
                  suspicious: 1,
                },
                last_analysis_results: {
                  ClamAV: { category: "malicious", result: "Eicar-Signature" },
                  HeuristicAV: { category: "suspicious", result: "Suspicious.HTML" },
                  CleanAV: { category: "undetected", result: null },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === CALLBACK_URL) {
        return new Response(JSON.stringify({ processed: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createVirusTotalScannerHandler(
      makeDeps({
        fetchImpl: fetchMock as unknown as typeof fetch,
        waitUntil: (p) => {
          backgroundTasks.push(p);
        },
      }),
    );

    const res = await handler(makeUploadRequest());
    expect(res.status).toBe(202);
    await Promise.all(backgroundTasks);

    const callbackCall = fetchMock.mock.calls.find(
      ([u]) => u.toString() === CALLBACK_URL,
    );
    const parsed = JSON.parse(String(callbackCall![1]?.body ?? "{}"));
    expect(parsed.scan_id).toBe(SCAN_ID);
    expect(parsed.status).toBe("failed");
    expect(parsed.result).toBe("malicious");
    expect(parsed.threats_detected).toEqual([
      "ClamAV: Eicar-Signature",
      "HeuristicAV: Suspicious.HTML",
    ]);
    expect(parsed.notes).toContain("ClamAV: Eicar-Signature");
  });

  it("uploads unknown file on 404, polls analyses until completed, and posts signed verdict", async () => {
    const backgroundTasks: Promise<unknown>[] = [];
    let pollCount = 0;
    const sleepMock = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://www.virustotal.com/api/v3/files/") && init?.method === "GET") {
        return new Response(JSON.stringify({ error: { code: "NotFoundError" } }), { status: 404 });
      }
      if (url === "https://www.virustotal.com/api/v3/files" && init?.method === "POST") {
        expect(new Headers(init?.headers).get("x-apikey")).toBe(VT_API_KEY);
        return new Response(
          JSON.stringify({ data: { id: "analysis-abc-123" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://www.virustotal.com/api/v3/analyses/analysis-abc-123") {
        pollCount += 1;
        if (pollCount === 1) {
          return new Response(
            JSON.stringify({ data: { attributes: { status: "queued" } } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                status: "completed",
                stats: { malicious: 0, suspicious: 0, harmless: 5, undetected: 60 },
                results: {},
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === CALLBACK_URL) {
        return new Response(JSON.stringify({ processed: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createVirusTotalScannerHandler(
      makeDeps({
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleep: sleepMock,
        pollIntervalMs: 10,
        maxPollAttempts: 3,
        waitUntil: (p) => {
          backgroundTasks.push(p);
        },
      }),
    );

    const res = await handler(makeUploadRequest());
    expect(res.status).toBe(202);
    await Promise.all(backgroundTasks);

    expect(pollCount).toBe(2);
    expect(sleepMock).toHaveBeenCalledTimes(2);
    const callbackCall = fetchMock.mock.calls.find(
      ([u]) => u.toString() === CALLBACK_URL,
    );
    expect(callbackCall).toBeDefined();
    const parsed = JSON.parse(String(callbackCall![1]?.body ?? "{}"));
    expect(parsed.status).toBe("passed");
    expect(parsed.result).toBe("clean");
  });

  it("fails closed with inconclusive callback on poll timeout or VirusTotal error", async () => {
    const backgroundTasks: Promise<unknown>[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://www.virustotal.com/api/v3/files/") && init?.method === "GET") {
        return new Response("Rate limited", { status: 429 });
      }
      if (url === CALLBACK_URL) {
        return new Response(JSON.stringify({ processed: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createVirusTotalScannerHandler(
      makeDeps({
        fetchImpl: fetchMock as unknown as typeof fetch,
        waitUntil: (p) => {
          backgroundTasks.push(p);
        },
      }),
    );

    const res = await handler(makeUploadRequest());
    expect(res.status).toBe(202);
    await Promise.all(backgroundTasks);

    const callbackCall = fetchMock.mock.calls.find(
      ([u]) => u.toString() === CALLBACK_URL,
    );
    expect(callbackCall).toBeDefined();
    const parsed = JSON.parse(String(callbackCall![1]?.body ?? "{}"));
    expect(parsed.scan_id).toBe(SCAN_ID);
    expect(parsed.status).toBe("failed");
    expect(parsed.result).toBe("inconclusive");
    expect(parsed.notes).toContain("429");
  });

  it("fails closed with inconclusive callback when completed analysis has empty stats", async () => {
    const backgroundTasks: Promise<unknown>[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://www.virustotal.com/api/v3/files/") && init?.method === "GET") {
        return new Response("", { status: 404 });
      }
      if (url === "https://www.virustotal.com/api/v3/files" && init?.method === "POST") {
        return new Response(JSON.stringify({ data: { id: "analysis-empty" } }), { status: 200 });
      }
      if (url === "https://www.virustotal.com/api/v3/analyses/analysis-empty") {
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                status: "completed",
                stats: { malicious: 0, suspicious: 0, harmless: 0, undetected: 0 },
                results: {},
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url === CALLBACK_URL) {
        return new Response(JSON.stringify({ processed: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createVirusTotalScannerHandler(
      makeDeps({
        fetchImpl: fetchMock as unknown as typeof fetch,
        sleep: vi.fn().mockResolvedValue(undefined),
        pollIntervalMs: 1,
        maxPollAttempts: 2,
        waitUntil: (p) => {
          backgroundTasks.push(p);
        },
      }),
    );

    const res = await handler(makeUploadRequest());
    expect(res.status).toBe(202);
    await Promise.all(backgroundTasks);

    const callbackCall = fetchMock.mock.calls.find(
      ([u]) => u.toString() === CALLBACK_URL,
    );
    const parsed = JSON.parse(String(callbackCall![1]?.body ?? "{}"));
    expect(parsed.status).toBe("failed");
    expect(parsed.result).toBe("inconclusive");
    expect(parsed.notes).toContain("without engine verdicts");
  });
});
