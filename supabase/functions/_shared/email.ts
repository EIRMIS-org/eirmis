import { resolveResendFrom, resolveResendTo } from "./resend.ts";

export interface EmailAttachment {
  filename: string;
  contentBase64: string;
  contentType?: string;
}

export interface EmailPayload {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: EmailAttachment[];
}

export interface EmailTransportConfig {
  resendApiKey?: string;
  resendFromEmail?: string;
  localSmtpHost?: string;
  localSmtpPort?: number;
}

export interface SmtpSendParams {
  host: string;
  port: number;
  from: string;
  to: string[];
  rawMessage: string;
}

export interface SendEmailDependencies {
  fetchImpl?: typeof fetch;
  smtpSend?: (params: SmtpSendParams) => Promise<void>;
}

const DEFAULT_LOCAL_FROM = "EIRMIS <noreply@eirmis.local>";
const DEFAULT_LOCAL_SMTP_PORT = 1025;

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function wrapBase64(base64: string, lineLength = 76): string {
  const compact = /\s/.test(base64) ? base64.replace(/\s+/g, "") : base64;
  const lines: string[] = [];
  for (let i = 0; i < compact.length; i += lineLength) {
    lines.push(compact.slice(i, i + lineLength));
  }
  return lines.join("\r\n");
}

function normalizeCrlf(value: string): string {
  return value.replace(/\r?\n/g, "\r\n");
}

function dotStuffSmtp(rawMessage: string): string {
  const stuffed = rawMessage.replaceAll("\r\n.", "\r\n..");
  return stuffed.startsWith(".") ? `.${stuffed}` : stuffed;
}

export function extractEmailAddress(address: string): string {
  const trimmed = sanitizeHeaderValue(address);
  const match = trimmed.match(/<([^>]+)>/);
  return (match ? match[1] : trimmed).trim();
}

export function readEmailTransportConfig(): EmailTransportConfig {
  const rawPort = Deno.env.get("LOCAL_SMTP_PORT")?.trim();
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : NaN;
  return {
    resendApiKey: Deno.env.get("RESEND_API_KEY")?.trim() || undefined,
    resendFromEmail: Deno.env.get("RESEND_FROM_EMAIL")?.trim() || undefined,
    localSmtpHost: Deno.env.get("LOCAL_SMTP_HOST")?.trim() || undefined,
    localSmtpPort:
      Number.isInteger(parsedPort) && parsedPort > 0
        ? parsedPort
        : DEFAULT_LOCAL_SMTP_PORT,
  };
}

export function hasEmailTransport(
  config: EmailTransportConfig & { requireFromEmail?: boolean },
): boolean {
  if (config.localSmtpHost?.trim()) {
    return true;
  }
  if (!config.resendApiKey?.trim()) {
    return false;
  }
  if (config.requireFromEmail) {
    return Boolean(config.resendFromEmail?.trim());
  }
  return true;
}

export function buildMimeMessage(
  payload: EmailPayload & { from: string; messageId: string },
): string {
  const fromHeader = sanitizeHeaderValue(payload.from);
  const toHeader = payload.to.map(sanitizeHeaderValue).join(", ");
  const subjectHeader = sanitizeHeaderValue(payload.subject);
  const messageIdHeader = sanitizeHeaderValue(payload.messageId);
  const dateHeader = new Date().toUTCString();

  const headers = [
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Subject: ${subjectHeader}`,
    `Date: ${dateHeader}`,
    `Message-ID: ${messageIdHeader}`,
    "MIME-Version: 1.0",
  ];

  const hasHtml = Boolean(payload.html);
  const hasAttachments = Boolean(payload.attachments?.length);

  if (!hasHtml && !hasAttachments) {
    return [
      ...headers,
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      normalizeCrlf(payload.text),
      "",
    ].join("\r\n");
  }

  const altBoundary = `eirmis-alt-${crypto.randomUUID().replaceAll("-", "")}`;
  const buildTextAndHtmlBody = (): string[] => {
    if (!hasHtml) {
      return [
        'Content-Type: text/plain; charset="utf-8"',
        "Content-Transfer-Encoding: 8bit",
        "",
        normalizeCrlf(payload.text),
      ];
    }
    return [
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      "",
      `--${altBoundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      normalizeCrlf(payload.text),
      `--${altBoundary}`,
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      normalizeCrlf(payload.html!),
      `--${altBoundary}--`,
    ];
  };

  if (!hasAttachments) {
    return [...headers, ...buildTextAndHtmlBody(), ""].join("\r\n");
  }

  const mixedBoundary = `eirmis-mix-${crypto.randomUUID().replaceAll("-", "")}`;
  const lines: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    "",
    `--${mixedBoundary}`,
    ...buildTextAndHtmlBody(),
  ];

  for (const attachment of payload.attachments ?? []) {
    const filename = sanitizeHeaderValue(attachment.filename).replaceAll(
      '"',
      "",
    );
    const contentType = sanitizeHeaderValue(
      attachment.contentType ?? "application/octet-stream",
    );
    lines.push(
      `--${mixedBoundary}`,
      `Content-Type: ${contentType}; name="${filename}"`,
      `Content-Disposition: attachment; filename="${filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(attachment.contentBase64),
    );
  }

  lines.push(`--${mixedBoundary}--`, "");
  return lines.join("\r\n");
}

async function readSmtpResponse(
  conn: Deno.Conn,
  decoder: TextDecoder,
): Promise<{ code: number; text: string }> {
  let buffer = "";
  const chunk = new Uint8Array(4096);
  while (true) {
    const bytesRead = await conn.read(chunk);
    if (bytesRead === null) {
      throw new Error("SMTP server closed connection unexpectedly.");
    }
    buffer += decoder.decode(chunk.subarray(0, bytesRead), { stream: true });
    const lines = buffer.split("\r\n").filter((line) => line.length > 0);
    if (lines.length > 0) {
      const lastLine = lines[lines.length - 1];
      if (/^\d{3} /.test(lastLine)) {
        return {
          code: Number.parseInt(lastLine.slice(0, 3), 10),
          text: buffer.trim(),
        };
      }
    }
  }
}

async function sendViaLocalSmtp(params: SmtpSendParams): Promise<void> {
  const conn = await Deno.connect({
    hostname: params.host,
    port: params.port,
  });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const writeAll = async (text: string): Promise<void> => {
    const bytes = encoder.encode(text);
    let offset = 0;
    while (offset < bytes.length) {
      offset += await conn.write(bytes.subarray(offset));
    }
  };

  const expectCode = async (
    command: string | null,
    expectedPrefix: number,
  ): Promise<void> => {
    if (command !== null) {
      await writeAll(`${command}\r\n`);
    }
    const response = await readSmtpResponse(conn, decoder);
    if (Math.floor(response.code / 100) !== expectedPrefix) {
      throw new Error(
        `SMTP command failed (${response.code}): ${response.text}`,
      );
    }
  };

  try {
    await expectCode(null, 2);
    await expectCode("EHLO eirmis.local", 2);
    await expectCode(`MAIL FROM:<${params.from}>`, 2);
    for (const recipient of params.to) {
      await expectCode(`RCPT TO:<${recipient}>`, 2);
    }
    await expectCode("DATA", 3);
    await writeAll(`${dotStuffSmtp(params.rawMessage)}\r\n.\r\n`);
    await expectCode(null, 2);
    await writeAll("QUIT\r\n");
  } finally {
    try {
      conn.close();
    } catch {
      // Ignore close errors after QUIT.
    }
  }
}

export async function sendEmail(
  payload: EmailPayload,
  config: EmailTransportConfig,
  deps: SendEmailDependencies = {},
): Promise<{ id: string }> {
  const localSmtpHost = config.localSmtpHost?.trim();
  if (localSmtpHost) {
    const fromHeader = config.resendFromEmail?.trim() || DEFAULT_LOCAL_FROM;
    const messageIdToken = `mailpit-${crypto.randomUUID()}`;
    const rawMessage = buildMimeMessage({
      ...payload,
      from: fromHeader,
      messageId: `<${messageIdToken}@eirmis.local>`,
    });
    const smtpSend = deps.smtpSend ?? sendViaLocalSmtp;
    await smtpSend({
      host: localSmtpHost,
      port: config.localSmtpPort ?? DEFAULT_LOCAL_SMTP_PORT,
      from: extractEmailAddress(fromHeader),
      to: payload.to.map(extractEmailAddress),
      rawMessage,
    });
    return { id: messageIdToken };
  }

  const resendApiKey = config.resendApiKey?.trim();
  if (!resendApiKey) {
    throw new Error("Email transport is not configured.");
  }
  const fromAddress = resolveResendFrom(
    config.resendFromEmail?.trim() || "EIRMIS <onboarding@resend.dev>",
  );
  const fetchImpl = deps.fetchImpl ?? fetch;

  const resendBodyPayload: Record<string, unknown> = {
    from: fromAddress,
    to: payload.to.map((recipient) => resolveResendTo(recipient, fromAddress)),
    subject: payload.subject,
    text: payload.text,
  };
  if (payload.html) {
    resendBodyPayload.html = payload.html;
  }
  if (payload.attachments?.length) {
    resendBodyPayload.attachments = payload.attachments.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.contentBase64,
    }));
  }

  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(resendBodyPayload),
  });

  let responseBody: unknown;
  try {
    responseBody = await response.json();
  } catch {
    throw new Error(`Resend returned an invalid response (${response.status}).`);
  }

  if (!response.ok) {
    throw new Error(
      `Resend request failed (${response.status}): ${JSON.stringify(responseBody)}`,
    );
  }

  if (
    responseBody === null ||
    typeof responseBody !== "object" ||
    !("id" in responseBody) ||
    typeof (responseBody as { id?: unknown }).id !== "string"
  ) {
    throw new Error("Resend response did not include a message ID.");
  }

  return { id: (responseBody as { id: string }).id };
}
