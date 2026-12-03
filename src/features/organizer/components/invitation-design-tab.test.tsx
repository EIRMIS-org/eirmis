// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setRole } from "@/lib/api";
import { resetMockOrganizerState } from "@/mocks/handlers";
import { server } from "@/mocks/server";
import { InvitationDesignTab } from "./invitation-design-tab";

const EVENT_ID = "55555555-5555-5555-5555-555555555555";
const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function renderDesignTab() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <InvitationDesignTab eventId={EVENT_ID} />
    </QueryClientProvider>,
  );
}

describe("InvitationDesignTab", () => {
  beforeAll(() => server.listen());

  afterEach(() => {
    cleanup();
    resetMockOrganizerState();
    server.resetHandlers();
  });

  afterAll(() => {
    server.close();
  });

  it("renders loading skeletons then current design, HTML preview, and gallery images", async () => {
    setRole("organizer");
    server.use(
      http.get("*/rest/v1/invitation_designs", () =>
        HttpResponse.json([
          {
            id: "11111111-1111-1111-1111-111111111111",
            event_id: EVENT_ID,
            design_type: "html",
            html_storage_path: `designs/${EVENT_ID}/invitation.html`,
            validation_status: "passed",
            validation_notes: null,
            scan_id: "scan-passed",
            created_at: "2026-10-01T00:00:00Z",
            updated_at: "2026-10-01T00:00:00Z",
          },
        ]),
      ),
    );
    renderDesignTab();

    expect(
      screen.getByLabelText("Loading invitation design"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Loading gallery images")).toBeInTheDocument();

    expect(
      await screen.findByText(`designs/${EVENT_ID}/invitation.html`),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Welcome to the Annual Gala"),
    ).toBeInTheDocument();

    const iframe = await screen.findByTitle("HTML Invitation Design preview");
    expect(iframe.tagName).toBe("IFRAME");
    expect(iframe).toHaveAttribute("sandbox", "");
    expect(iframe).toHaveAttribute("referrerpolicy", "no-referrer");
  });

  it("hides the HTML preview when validation status is pending", async () => {
    setRole("organizer");
    server.use(
      http.get("*/rest/v1/invitation_designs", () =>
        HttpResponse.json([
          {
            id: "11111111-1111-1111-1111-111111111111",
            event_id: EVENT_ID,
            design_type: "html",
            html_storage_path: `${EVENT_ID}/pending.html`,
            validation_status: "pending",
            validation_notes: null,
            scan_id: "scan-1",
            created_at: "2026-10-01T00:00:00Z",
            updated_at: "2026-10-01T00:00:00Z",
          },
        ]),
      ),
    );

    renderDesignTab();

    expect(
      await screen.findByText(`${EVENT_ID}/pending.html`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/preview becomes available once structural validation/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByTitle("HTML Invitation Design preview"),
    ).not.toBeInTheDocument();
  });

  it("renders error state with retry and empty state", async () => {
    setRole("organizer");
    let failOnce = true;
    server.use(
      http.get("*/rest/v1/invitation_images", () => {
        if (failOnce) {
          failOnce = false;
          return HttpResponse.json(
            { code: "500", message: "Error", details: null, hint: null },
            { status: 500 },
          );
        }
        return HttpResponse.json([]);
      }),
    );

    const user = userEvent.setup();
    renderDesignTab();

    expect(
      await screen.findByText("Unable to load gallery images."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /retry/i }));
    expect(
      await screen.findByText("No gallery images added yet"),
    ).toBeInTheDocument();
  });

  it("uploads a gallery image via file picker and renders it in the table", async () => {
    setRole("organizer");
    const user = userEvent.setup();
    renderDesignTab();

    await screen.findByText("Welcome to the Annual Gala");

    await user.click(screen.getByRole("button", { name: /^add image$/i }));

    const fileInput = screen.getByLabelText(/image file/i);
    const validFile = new File([PNG_HEADER], "stage-lights.png", {
      type: "image/png",
    });
    await user.upload(fileInput, validFile);
    await user.type(screen.getByLabelText(/caption/i), "Stage lighting");

    const dialogSubmit = screen
      .getAllByRole("button", { name: /^add image$/i })
      .at(-1)!;
    await user.click(dialogSubmit);

    await waitFor(() => {
      expect(screen.getByText("Stage lighting")).toBeInTheDocument();
    });
  });

  it("validates gallery image file type before uploading", async () => {
    setRole("organizer");
    const user = userEvent.setup({ applyAccept: false });
    renderDesignTab();

    await screen.findByText("Welcome to the Annual Gala");

    await user.click(screen.getByRole("button", { name: /^add image$/i }));

    const fileInput = screen.getByLabelText(/image file/i);
    const badFile = new File(["not-an-image"], "malicious.svg", {
      type: "image/svg+xml",
    });
    await user.upload(fileInput, badFile);

    expect(
      screen.getByText(/only jpeg, png, and webp images are supported/i),
    ).toBeInTheDocument();
  });

  it("rejects a spoofed text file renamed with a PNG extension before uploading", async () => {
    setRole("organizer");
    const user = userEvent.setup();
    renderDesignTab();

    await screen.findByText("Welcome to the Annual Gala");

    await user.click(screen.getByRole("button", { name: /^add image$/i }));

    const fileInput = screen.getByLabelText(/image file/i);
    const spoofedFile = new File(["not actually a png"], "hero.png", {
      type: "image/png",
    });
    await user.upload(fileInput, spoofedFile);

    expect(
      await screen.findByText(/valid jpeg, png, or webp image/i),
    ).toBeInTheDocument();
  });
});
