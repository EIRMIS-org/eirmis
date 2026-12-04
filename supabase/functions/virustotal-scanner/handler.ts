export interface VirusTotalScannerDeps {
  scannerApiKey: string | undefined;
  scannerCallbackUrl: string | undefined;
  scannerWebhookSecret: string | undefined;
  virusTotalApiKey: string | undefined;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface VirusTotalStats {
  malicious?: number;
  suspicious?: number;
  harmless?: number;
  undetected?: number;
}

interface VirusTotalEngineResult {
  category?: string;
  engine_name?: string;
  result?: string | null;
}

interface ScanVerdictPayload {
  scan_id: string;
  status: "passed" | "failed";
  result: "clean" | "malicious" | "inconclusive";
  threats_detected: string[];
  notes: string | null;
}

const DEFAULT_VT_BASE_URL = "https://www.virustotal.com/api/v3";
const DEFAULT_POLL_INTERVAL_MS = 15_000;
const DEFAULT_MAX_POLL_ATTEMPTS = 8;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ code, message, details: null, hint: null }, status);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

async function signHmacSha256(rawBody: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  return `sha256=${bytesToHex(new Uint8Array(sig))}`;
}

function hasCompletedStats(stats: VirusTotalStats | undefined): boolean {
  if (!stats) return false;
  const total =
    (stats.malicious ?? 0) +
    (stats.suspicious ?? 0) +
    (stats.harmless ?? 0) +
    (stats.undetected ?? 0);
  return total > 0;
}

function evaluateStats(
  scanId: string,
  stats: VirusTotalStats | undefined,
  results: Record<string, VirusTotalEngineResult> | undefined,
): ScanVerdictPayload {
  const malicious = stats?.malicious ?? 0;
  const suspicious = stats?.suspicious ?? 0;
  if (malicious > 0 || suspicious > 0) {
    const threats: string[] = [];
    if (results) {
      for (const [engine, entry] of Object.entries(results)) {
        if (entry.category === "malicious" || entry.category === "suspicious") {
          const label = entry.result
            ? `${engine}: ${entry.result}`
            : `${engine}: ${entry.category}`;
          threats.push(label);
        }
      }
    }
    return {
      scan_id: scanId,
      status: "failed",
      result: "malicious",
      threats_detected: threats,
      notes:
        threats.length > 0
          ? `VirusTotal flagged threats (${malicious} malicious, ${suspicious} suspicious): ${threats.slice(0, 5).join(", ")}`
          : `VirusTotal flagged file (${malicious} malicious, ${suspicious} suspicious).`,
    };
  }

  return {
    scan_id: scanId,
    status: "passed",
    result: "clean",
    threats_detected: [],
    notes: null,
  };
}

function inconclusiveVerdict(scanId: string, reason: string): ScanVerdictPayload {
  return {
    scan_id: scanId,
    status: "failed",
    result: "inconclusive",
    threats_detected: [],
    notes: reason,
  };
}

async function postSignedCallback(
  fetchImpl: typeof fetch,
  callbackUrl: string,
  webhookSecret: string,
  payload: ScanVerdictPayload,
): Promise<void> {
  const rawBody = JSON.stringify(payload);
  const signature = await signHmacSha256(rawBody, webhookSecret);
  const res = await fetchImpl(callbackUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-scanner-signature": signature,
    },
    body: rawBody,
  });
  if (!res.ok) {
    console.error(
      `virustotal-scanner: callback POST failed with status ${res.status} for scan_id=${payload.scan_id}`,
    );
  }
}

async function runVirusTotalScan(params: {
  scanId: string;
  fileName: string;
  fileBytes: ArrayBuffer;
  vtBaseUrl: string;
  virusTotalApiKey: string;
  pollIntervalMs: number;
  maxPollAttempts: number;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}): Promise<ScanVerdictPayload> {
  const {
    scanId,
    fileName,
    fileBytes,
    vtBaseUrl,
    virusTotalApiKey,
    pollIntervalMs,
    maxPollAttempts,
    fetchImpl,
    sleep,
  } = params;

  const hash = await sha256Hex(fileBytes);
  const lookupRes = await fetchImpl(`${vtBaseUrl}/files/${hash}`, {
    method: "GET",
    headers: { "x-apikey": virusTotalApiKey },
  });

  if (lookupRes.ok) {
    const lookupJson = (await lookupRes.json()) as {
      data?: {
        attributes?: {
          last_analysis_stats?: VirusTotalStats;
          last_analysis_results?: Record<string, VirusTotalEngineResult>;
        };
      };
    };
    const stats = lookupJson.data?.attributes?.last_analysis_stats;
    if (hasCompletedStats(stats)) {
      return evaluateStats(
        scanId,
        stats,
        lookupJson.data?.attributes?.last_analysis_results,
      );
    }
  } else if (lookupRes.status !== 404) {
    return inconclusiveVerdict(
      scanId,
      `VirusTotal file lookup failed (HTTP ${lookupRes.status}).`,
    );
  }

  // Upload unknown (or unanalyzed) file to VirusTotal
  const uploadForm = new FormData();
  uploadForm.set(
    "file",
    new Blob([fileBytes], { type: "text/html" }),
    fileName,
  );
  const uploadRes = await fetchImpl(`${vtBaseUrl}/files`, {
    method: "POST",
    headers: { "x-apikey": virusTotalApiKey },
    body: uploadForm,
  });

  if (!uploadRes.ok) {
    return inconclusiveVerdict(
      scanId,
      `VirusTotal file upload failed (HTTP ${uploadRes.status}).`,
    );
  }

  const uploadJson = (await uploadRes.json()) as { data?: { id?: string } };
  const analysisId = uploadJson.data?.id;
  if (!analysisId) {
    return inconclusiveVerdict(
      scanId,
      "VirusTotal upload response did not include an analysis ID.",
    );
  }

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    await sleep(pollIntervalMs);
    const analysisRes = await fetchImpl(`${vtBaseUrl}/analyses/${analysisId}`, {
      method: "GET",
      headers: { "x-apikey": virusTotalApiKey },
    });

    if (!analysisRes.ok) {
      return inconclusiveVerdict(
        scanId,
        `VirusTotal analysis poll failed (HTTP ${analysisRes.status}).`,
      );
    }

    const analysisJson = (await analysisRes.json()) as {
      data?: {
        attributes?: {
          status?: string;
          stats?: VirusTotalStats;
          results?: Record<string, VirusTotalEngineResult>;
        };
      };
    };
    const attrs = analysisJson.data?.attributes;
    if (attrs?.status === "completed") {
      if (!hasCompletedStats(attrs.stats)) {
        return inconclusiveVerdict(
          scanId,
          "VirusTotal completed analysis without engine verdicts.",
        );
      }
      return evaluateStats(scanId, attrs.stats, attrs.results);
    }
  }

  return inconclusiveVerdict(
    scanId,
    "VirusTotal scan timed out before completing analysis. Please re-upload.",
  );
}

export function createVirusTotalScannerHandler(
  deps: VirusTotalScannerDeps,
): (req: Request) => Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const vtBaseUrl = DEFAULT_VT_BASE_URL;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = deps.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response("ok", { status: 200, headers: corsHeaders });
    }
    if (req.method !== "POST") {
      return errorResponse("METHOD_NOT_ALLOWED", "Method Not Allowed.", 405);
    }

    const scannerApiKey = deps.scannerApiKey?.trim() ?? "";
    const scannerCallbackUrl = deps.scannerCallbackUrl?.trim() ?? "";
    const scannerWebhookSecret = deps.scannerWebhookSecret?.trim() ?? "";
    const virusTotalApiKey = deps.virusTotalApiKey?.trim() ?? "";

    if (
      !scannerApiKey ||
      !scannerCallbackUrl ||
      !scannerWebhookSecret ||
      !virusTotalApiKey
    ) {
      console.error(
        "virustotal-scanner is missing required configuration (SCANNER_API_KEY, SCANNER_CALLBACK_URL, SCANNER_WEBHOOK_SECRET, or VIRUSTOTAL_API_KEY).",
      );
      return errorResponse(
        "FUNCTION_NOT_CONFIGURED",
        "Scanner adapter is not configured.",
        500,
      );
    }

    const authHeader = req.headers.get("authorization") ?? "";
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const token = bearerMatch?.[1]?.trim() ?? "";
    if (!token || !timingSafeEqual(token, scannerApiKey)) {
      return errorResponse("UNAUTHORIZED", "Invalid scanner API key.", 401);
    }

    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return errorResponse(
        "INVALID_REQUEST",
        "Expected multipart form data.",
        400,
      );
    }

    const scanIdRaw = form.get("scan_id");
    const scanId = typeof scanIdRaw === "string" ? scanIdRaw.trim() : "";
    if (!uuidPattern.test(scanId)) {
      return errorResponse(
        "INVALID_REQUEST",
        "scan_id must be a valid UUID.",
        400,
      );
    }

    const callbackUrlRaw = form.get("callback_url");
    const callbackUrl =
      typeof callbackUrlRaw === "string" ? callbackUrlRaw.trim() : "";
    if (!callbackUrl || callbackUrl !== scannerCallbackUrl) {
      return errorResponse(
        "INVALID_CALLBACK_URL",
        "callback_url does not match configured SCANNER_CALLBACK_URL.",
        400,
      );
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
      return errorResponse("INVALID_REQUEST", "HTML file is required.", 400);
    }

    const fileBytes = await file.arrayBuffer();
    const fileName = file.name || `${scanId}.html`;

    const scanTask = (async () => {
      let verdict: ScanVerdictPayload;
      try {
        verdict = await runVirusTotalScan({
          scanId,
          fileName,
          fileBytes,
          vtBaseUrl,
          virusTotalApiKey,
          pollIntervalMs,
          maxPollAttempts,
          fetchImpl,
          sleep,
        });
      } catch (err) {
        console.error("virustotal-scanner background error:", err);
        verdict = inconclusiveVerdict(
          scanId,
          "Unexpected error while scanning file with VirusTotal.",
        );
      }

      try {
        await postSignedCallback(
          fetchImpl,
          scannerCallbackUrl,
          scannerWebhookSecret,
          verdict,
        );
      } catch (callbackErr) {
        console.error("virustotal-scanner callback delivery error:", callbackErr);
      }
    })();

    if (deps.waitUntil) {
      deps.waitUntil(scanTask);
    } else {
      void scanTask;
    }

    return jsonResponse({ accepted: true, scan_id: scanId }, 202);
  };
}
