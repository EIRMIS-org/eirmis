# EIRMIS

Event invitation, RSVP, capacity management, and attendee check-in domain.

## Language

**Event Capacity**:
The maximum number of approved attendees on accepted invitations allowed for an event.
_Avoid_: Capacity ceiling, seat limit, headroom

**Approved Headcount**:
The total number of approved attendees on accepted invitations currently occupying seats for an event.
_Avoid_: Party size total, current count

**Waitlist Promotion**:
The strict first-in, first-out advancement of a waitlisted invitation into accepted status when event capacity permits, reserving a single seat for the primary attendee while leaving any additional attendees pending organizer review.
_Avoid_: Waitlist bump, auto-approval

**Waitlist Position**:
A waitlisted invitation's place in the first-in, first-out queue for Waitlist Promotion. Leaving the waitlist without being promoted forfeits the position so any subsequent re-entry starts at the back of the line.
_Avoid_: Queue slot, waitlist rank

**Primary Attendee**:
The invited guest represented by an invitation, whose seat is reserved while the invitation is accepted and released if the invitation is declined.
_Avoid_: Main guest, lead attendee

**Additional Attendee**:
A non-primary attendee submitted under an invitation who remains pending and consumes no event capacity until explicitly approved by the organizer.
_Avoid_: Plus-one, companion, extra guest

**HTML Invitation Design**:
A self-contained HTML file uploaded as an event's invitation design that remains hidden from guests until it passes both structural validation and asynchronous malware scanning.
_Avoid_: Custom HTML, HTML template

**Scan Job**:
A single malware-scanning submission tied to one uploaded HTML Invitation Design, whose verdict applies only while that upload is still the event's active pending design.
_Avoid_: Scan request, validation run

**Party Size Limit**:
The maximum number of attendees permitted on a single invitation's roster, including the primary attendee and any additional attendees.
_Avoid_: Roster ceiling, allocated party ceiling, party slots

**Headcount Increase Request**:
A guest's request to raise an accepted invitation's party size limit by a specified number of additional attendees, which an organizer either approves in full or rejects.
_Avoid_: Extra headcount ticket, capacity bump request

**System Administrator**:
A provisioned operator who verifies organizer accounts and manages organization-wide defaults without access to individual event guest lists, RSVPs, or attendee records.
_Avoid_: Superuser, event admin, org owner

**Organizer Verification**:
The manual approval gate through which a System Administrator transitions a newly registered organizer from pending to active so they may create and manage events.
_Avoid_: Organizer onboarding, KYC

**Organization Settings**:
The single set of organization-wide configuration and security defaults managed exclusively by System Administrators.
_Avoid_: Tenant config, system preferences, global flags

**Check-in Staff**:
An event-scoped operator granted permission to scan attendee QR passes and view the attendee list only for events to which they hold an active Check-in Assignment.
_Avoid_: Scanner user, gate admin

**Check-in Assignment**:
An organizer's grant of check-in access for a specific event to a staff member, which moves through `invited`, `active`, and `revoked` states; only an `active` assignment authorizes scanning during the event's active date or time window.
_Avoid_: Staff link, gate permission

**Checked-in Attendance**:
The count of approved attendees for an event who have completed a verified check-in, distinct from Approved Headcount.
_Avoid_: Headcount, total guests

**Re-entry**:
A subsequent scan of an already checked-in attendee's valid pass, treated as a non-mutating warning that preserves the original check-in timestamp and actor rather than incrementing Checked-in Attendance.
_Avoid_: Duplicate check-in error, second entry

**Organizer**:
An event owner whose account must pass Organizer Verification before they can create and publish events, invite guests, review Additional Attendees and Headcount Increase Requests, dispatch QR Bundles, and review Checked-in Attendance and audit history for their own events.
_Avoid_: Event host, event manager

**QR Bundle**:
A compiled set of check-in QR passes for all approved attendees on an accepted invitation, delivered to the invited guest either automatically once all pending Additional Attendees on that invitation have been decided or manually by the Organizer.
_Avoid_: Pass pack, ticket email, QR PDF
