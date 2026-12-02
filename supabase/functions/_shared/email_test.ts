import {
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.177.0/testing/asserts.ts";
import {
  buildMimeMessage,
  extractEmailAddress,
  hasEmailTransport,
  sendEmail,
} from "./email.ts";

Deno.test("hasEmailTransport returns true when localSmtpHost is configured without Resend keys", () => {
  assertEquals(
    hasEmailTransport({
      localSmtpHost: "supabase_inbucket_eirmis",
      requireFromEmail: true,
    }),
    true,
  );
  assertEquals(
    hasEmailTransport({
      localSmtpHost: "   ",
      requireFromEmail: true,
    }),
    false,
  );
});

Deno.test("hasEmailTransport checks Resend keys when localSmtpHost is absent", () => {
  assertEquals(
    hasEmailTransport({
      resendApiKey: "re_test_123",
      resendFromEmail: "EIRMIS <noreply@eirmis.example>",
      requireFromEmail: true,
    }),
    true,
  );
  assertEquals(
    hasEmailTransport({
      resendApiKey: "re_test_123",
      requireFromEmail: true,
    }),
    false,
  );
  assertEquals(
    hasEmailTransport({
      resendApiKey: "re_test_123",
      requireFromEmail: false,
    }),
    true,
  );
});

Deno.test("extractEmailAddress unwraps display-name angle brackets", () => {
  assertEquals(
    extractEmailAddress("EIRMIS <noreply@eirmis.local>"),
    "noreply@eirmis.local",
  );
  assertEquals(
    extractEmailAddress("guest@example.com"),
    "guest@example.com",
  );
});

Deno.test("buildMimeMessage formats multipart/mixed with PDF attachment", () => {
  const mime = buildMimeMessage({
    from: "EIRMIS <noreply@eirmis.local>",
    to: ["guest-a@example.com"],
    subject: "Your QR Code Passes for Gala",
    text: "Attached are your passes.",
    html: "<p>Attached are your passes.</p>",
    messageId: "<test-msg-1@eirmis.local>",
    attachments: [
      {
        filename: "qr-codes.pdf",
        contentBase64: "JVBERi0xLjQK",
        contentType: "application/pdf",
      },
    ],
  });

  assertStringIncludes(mime, "From: EIRMIS <noreply@eirmis.local>\r\n");
  assertStringIncludes(mime, "To: guest-a@example.com\r\n");
  assertStringIncludes(mime, "Subject: Your QR Code Passes for Gala\r\n");
  assertStringIncludes(mime, "Message-ID: <test-msg-1@eirmis.local>\r\n");
  assertStringIncludes(mime, 'Content-Type: multipart/mixed; boundary="');
  assertStringIncludes(mime, 'Content-Type: multipart/alternative; boundary="');
  assertStringIncludes(mime, "Attached are your passes.");
  assertStringIncludes(mime, "<p>Attached are your passes.</p>");
  assertStringIncludes(
    mime,
    'Content-Type: application/pdf; name="qr-codes.pdf"\r\n',
  );
  assertStringIncludes(
    mime,
    'Content-Disposition: attachment; filename="qr-codes.pdf"\r\n',
  );
  assertStringIncludes(mime, "JVBERi0xLjQK");
});

Deno.test("sendEmail routes to local SMTP preserving synthetic recipient when localSmtpHost is set", async () => {
  const captured: Array<{
    host: string;
    port: number;
    from: string;
    to: string[];
    rawMessage: string;
  }> = [];

  const result = await sendEmail(
    {
      to: ["synthetic-guest@example.com"],
      subject: "QR Passes",
      text: "Hello",
    },
    {
      localSmtpHost: "supabase_inbucket_eirmis",
      localSmtpPort: 1025,
      resendFromEmail: "EIRMIS <noreply@eirmis.local>",
    },
    {
      smtpSend: async (params) => {
        captured.push(params);
      },
    },
  );

  assertMatch(result.id, /^mailpit-/);
  assertEquals(captured.length, 1);
  assertEquals(captured[0].host, "supabase_inbucket_eirmis");
  assertEquals(captured[0].port, 1025);
  assertEquals(captured[0].from, "noreply@eirmis.local");
  assertEquals(captured[0].to, ["synthetic-guest@example.com"]);
  assertStringIncludes(captured[0].rawMessage, "To: synthetic-guest@example.com");
});

Deno.test("sendEmail routes to Resend HTTP API when localSmtpHost is unset", async () => {
  let calledUrl = "";
  let sentBody: Record<string, unknown> = {};

  const result = await sendEmail(
    {
      to: ["guest@example.com"],
      subject: "Approved",
      text: "Approved text",
    },
    {
      resendApiKey: "re_live_key",
      resendFromEmail: "EIRMIS <noreply@yourdomain.com>",
    },
    {
      fetchImpl: async (input, init) => {
        calledUrl = String(input);
        sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        return new Response(JSON.stringify({ id: "resend_msg_123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );

  assertEquals(calledUrl, "https://api.resend.com/emails");
  assertEquals(result.id, "resend_msg_123");
  assertEquals(sentBody.from, "EIRMIS <onboarding@resend.dev>");
  assertEquals(sentBody.to, ["delivered@resend.dev"]);
});

Deno.test("sendEmail rejects when Resend returns non-2xx", async () => {
  await assertRejects(
    () =>
      sendEmail(
        {
          to: ["guest@example.com"],
          subject: "Fail",
          text: "Fail",
        },
        {
          resendApiKey: "re_live_key",
          resendFromEmail: "EIRMIS <noreply@eirmis.io>",
        },
        {
          fetchImpl: async () =>
            new Response(JSON.stringify({ message: "bad key" }), {
              status: 403,
            }),
        },
      ),
    Error,
    "Resend request failed (403)",
  );
});
