import nodemailer, { Transporter } from "nodemailer";
import { env } from "../config/env";
import { mailSender, parseAddress } from "./settings.service";

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: MailAttachment[];
}

function describeAttachment(attachment: MailAttachment) {
  const kb = (attachment.content.length / 1024).toFixed(1);
  return `${attachment.filename} (${attachment.contentType ?? "application/octet-stream"}, ${kb} KB)`;
}

let transporter: Transporter | null = null;

/** Sender name/address from the system settings, else MAIL_FROM. Never fails. */
async function resolveSender(): Promise<{ name: string; address: string }> {
  try {
    return await mailSender();
  } catch (err) {
    console.error("Failed to read the mail sender from the system settings:", err);
    return parseAddress(env.mailFrom);
  }
}

function formatSender(sender: { name: string; address: string }) {
  if (!sender.name) return sender.address;
  const name = /[",;<>@()]/.test(sender.name) ? `"${sender.name.replace(/"/g, "")}"` : sender.name;
  return `${name} <${sender.address}>`;
}

function getTransporter(): Transporter {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.secure,
      ...(env.smtp.user ? { auth: { user: env.smtp.user, pass: env.smtp.pass } } : {}),
    });
  }
  return transporter;
}

/**
 * Sends an email over SMTP. When SMTP_HOST isn't configured (local dev)
 * the message is printed to the server console instead, so flows like
 * password reset can still be tested end to end.
 */
export async function sendMail(message: MailMessage): Promise<void> {
  const sender = await resolveSender();
  if (!env.smtp.host) {
    console.log(
      [
        "",
        "──────── Email (SMTP not configured, not sent) ────────",
        `From:    ${formatSender(sender)}`,
        `To:      ${message.to}`,
        `Subject: ${message.subject}`,
        ...(message.attachments?.length
          ? [`Attachments: ${message.attachments.map(describeAttachment).join(", ")}`]
          : []),
        "",
        message.text,
        "───────────────────────────────────────────────────────",
        "",
      ].join("\n")
    );
    return;
  }

  await getTransporter().sendMail({ from: formatSender(sender), ...message });
}
