const sendMailMock = jest.fn();
const createTransportMock = jest.fn(() => ({ sendMail: sendMailMock }));

jest.mock("nodemailer", () => ({
  __esModule: true,
  default: { createTransport: createTransportMock },
}));

// The sender can be overridden in the system settings; none stored by default.
const findSetting = jest.fn();
jest.mock("../src/config/prisma", () => ({
  prisma: { setting: { findUnique: (...args: unknown[]) => findSetting(...args) } },
}));

// mail.service reads env at import, so load a fresh copy per case.
function loadMailService(vars: Record<string, string | undefined>) {
  const saved = { ...process.env };
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  try {
    let service: typeof import("../src/services/mail.service") | undefined;
    jest.isolateModules(() => {
      service = require("../src/services/mail.service");
    });
    return service!;
  } finally {
    process.env = saved;
  }
}

const MESSAGE = { to: "someone@example.com", subject: "Hello", text: "Body with https://link" };

beforeEach(() => {
  sendMailMock.mockReset();
  createTransportMock.mockClear();
  findSetting.mockReset();
  findSetting.mockResolvedValue(null);
});

describe("sendMail", () => {
  it("prints the email to the console when SMTP isn't configured", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const { sendMail } = loadMailService({ SMTP_HOST: undefined });

    await sendMail(MESSAGE);

    expect(createTransportMock).not.toHaveBeenCalled();
    const printed = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(printed).toContain("To:      someone@example.com");
    expect(printed).toContain("Subject: Hello");
    expect(printed).toContain("Body with https://link");
    log.mockRestore();
  });

  it("mentions attachments in the console copy", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const { sendMail } = loadMailService({ SMTP_HOST: undefined });

    await sendMail({
      ...MESSAGE,
      attachments: [{ filename: "INV-2026-0001.pdf", content: Buffer.alloc(2048), contentType: "application/pdf" }],
    });

    const printed = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(printed).toContain("Attachments: INV-2026-0001.pdf (application/pdf, 2.0 KB)");
    log.mockRestore();
  });

  it("passes attachments to SMTP", async () => {
    const { sendMail } = loadMailService({ SMTP_HOST: "smtp.example.com" });
    sendMailMock.mockResolvedValue({});
    const attachments = [{ filename: "a.pdf", content: Buffer.from("%PDF"), contentType: "application/pdf" }];

    await sendMail({ ...MESSAGE, attachments });

    expect(sendMailMock.mock.calls[0][0].attachments).toEqual(attachments);
  });

  it("sends over SMTP when configured", async () => {
    const { sendMail } = loadMailService({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "465",
      SMTP_SECURE: "true",
      SMTP_USER: "mailer",
      SMTP_PASS: "secret",
      MAIL_FROM: "BestTech <hello@example.com>",
    });
    sendMailMock.mockResolvedValue({});

    await sendMail(MESSAGE);

    expect(createTransportMock).toHaveBeenCalledWith({
      host: "smtp.example.com",
      port: 465,
      secure: true,
      auth: { user: "mailer", pass: "secret" },
    });
    expect(sendMailMock).toHaveBeenCalledWith({ from: "BestTech <hello@example.com>", ...MESSAGE });
  });

  it("uses the sender from the system settings over MAIL_FROM", async () => {
    findSetting.mockResolvedValue({ key: "system", value: { mailFromName: "Acme, Billing", mailFromEmail: "" } });
    const { sendMail } = loadMailService({ SMTP_HOST: "smtp.example.com", MAIL_FROM: "BestTech <hello@example.com>" });
    sendMailMock.mockResolvedValue({});

    await sendMail(MESSAGE);

    expect(sendMailMock).toHaveBeenCalledWith({ from: '"Acme, Billing" <hello@example.com>', ...MESSAGE });
  });

  it("omits auth when no SMTP user is set", async () => {
    const { sendMail } = loadMailService({ SMTP_HOST: "localhost", SMTP_PORT: "1025", SMTP_USER: undefined });
    sendMailMock.mockResolvedValue({});

    await sendMail(MESSAGE);

    expect(createTransportMock).toHaveBeenCalledWith({ host: "localhost", port: 1025, secure: false });
  });
});
