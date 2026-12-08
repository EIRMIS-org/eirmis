import { createVirusTotalScannerHandler } from "./handler.ts";

declare const EdgeRuntime:
  | { waitUntil: (promise: Promise<unknown>) => void }
  | undefined;

Deno.serve((req) => {
  const handler = createVirusTotalScannerHandler({
    scannerApiKey: Deno.env.get("SCANNER_API_KEY"),
    scannerCallbackUrl: Deno.env.get("SCANNER_CALLBACK_URL"),
    scannerWebhookSecret: Deno.env.get("SCANNER_WEBHOOK_SECRET"),
    virusTotalApiKey: Deno.env.get("VIRUSTOTAL_API_KEY"),
    waitUntil:
      typeof EdgeRuntime !== "undefined" &&
      typeof EdgeRuntime.waitUntil === "function"
        ? (promise) => EdgeRuntime.waitUntil(promise)
        : undefined,
  });

  return handler(req);
});
