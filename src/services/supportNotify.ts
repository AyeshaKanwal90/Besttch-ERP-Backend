import { env } from "../config/env";
import { sendMail } from "./mail.service";
import { getBusinessSettings, getSystemSettings } from "./settings.service";

/**
 * Support emails. New requests and client replies go to the support
 * inbox (system setting supportEmail, else business setting companyEmail,
 * else SUPPORT_EMAIL, else skipped
 * with a log line); staff replies go to the client who opened the
 * request. A failed email never fails the request: it is logged.
 */

interface TicketRef {
  id: number;
  ticketNumber: string;
  subject: string;
  company: { name: string };
}

export async function supportInboxAddress(): Promise<string | null> {
  const [system, settings] = await Promise.all([getSystemSettings(), getBusinessSettings()]);
  return system.supportEmail.trim() || settings.companyEmail.trim() || env.supportEmail || null;
}

async function deliver(message: { to: string; subject: string; text: string }, what: string) {
  try {
    await sendMail(message);
  } catch (err) {
    console.error(`Failed to send the ${what} email:`, err);
  }
}

/** A new request (`isNew`) or a client reply, to the support inbox. */
export async function notifySupportInbox(ticket: TicketRef, message: { body: string; authorName: string }, isNew: boolean) {
  let to: string | null;
  try {
    to = await supportInboxAddress();
  } catch (err) {
    console.error("Failed to read the support inbox address:", err);
    return;
  }
  if (!to) {
    console.log(`Support email for ${ticket.ticketNumber} skipped: set companyEmail in the business settings or SUPPORT_EMAIL.`);
    return;
  }

  await deliver(
    {
      to,
      subject: `[${ticket.ticketNumber}] ${ticket.subject}`,
      text: [
        `${isNew ? "New request" : "New reply"} from ${message.authorName} (${ticket.company.name}):`,
        "",
        message.body,
        "",
        `Open it in BestTech: ${env.appUrl}/dashboard/support/${ticket.id}`,
      ].join("\n"),
    },
    "support inbox"
  );
}

/** A staff reply, to the client who opened the request. */
export async function notifyTicketCreator(
  ticket: TicketRef & { createdBy: { name: string; email: string } },
  message: { body: string; authorName: string }
) {
  await deliver(
    {
      to: ticket.createdBy.email,
      subject: `Re: [${ticket.ticketNumber}] ${ticket.subject}`,
      text: [
        `Hi ${ticket.createdBy.name},`,
        "",
        `${message.authorName} from BestTech replied to your request:`,
        "",
        message.body,
        "",
        `View the conversation and reply: ${env.appUrl}/client/support/${ticket.id}`,
      ].join("\n"),
    },
    "support reply"
  );
}
