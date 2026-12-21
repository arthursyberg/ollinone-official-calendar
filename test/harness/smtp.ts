import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

/** One message the recording SMTP server accepted, decoded. */
export interface Mail {
  from: string;
  /** Envelope recipients. */
  to: string[];
  /** The `AUTH` credentials the client used, if any. */
  auth: { username: string; password: string } | null;
  /** Header names lower-cased, values decoded (RFC 2047). */
  headers: Map<string, string>;
  subject: string;
  /** The text body, decoded (quoted-printable or base64). */
  text: string;
  raw: string;
}

export interface RecordingSmtpServer {
  host: string;
  port: number;
  /** Every message received so far, oldest first. */
  messages: Mail[];
  /** Messages to `address`. */
  to(address: string): Mail[];
  /** Makes the next `count` messages fail with a temporary error (451). */
  failNext(count: number): void;
  /** How many of those failures are still to come. */
  failing(): number;
  stop(): Promise<void>;
}

/**
 * A recording SMTP server, as the spec's Testing Decisions ask: accepts
 * every message (with or without AUTH PLAIN/LOGIN, no TLS) and keeps it,
 * decoded, for a test to read.
 */
export async function startRecordingSmtpServer(): Promise<RecordingSmtpServer> {
  const messages: Mail[] = [];
  let failures = 0;
  const sockets = new Set<Socket>();

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setEncoding("utf8");
    let buffer = "";
    let from = "";
    let to: string[] = [];
    let auth: Mail["auth"] = null;
    let state: "command" | "data" | "auth-login-user" | "auth-login-pass" = "command";
    let data: string[] = [];
    let loginUser = "";
    const send = (line: string) => socket.write(`${line}\r\n`);
    send("220 recording.smtp.test ESMTP");

    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (state === "data") {
          if (line === ".") {
            state = "command";
            if (failures > 0) {
              failures--;
              send("451 try again later");
            } else {
              messages.push(decode(from, to, auth, data.join("\r\n")));
              send("250 queued");
            }
            data = [];
          } else data.push(line.startsWith("..") ? line.slice(1) : line);
          continue;
        }
        if (state === "auth-login-user") {
          loginUser = Buffer.from(line, "base64").toString();
          state = "auth-login-pass";
          send("334 UGFzc3dvcmQ6");
          continue;
        }
        if (state === "auth-login-pass") {
          auth = { username: loginUser, password: Buffer.from(line, "base64").toString() };
          state = "command";
          send("235 ok");
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO") {
          send("250-recording.smtp.test");
          send("250-AUTH PLAIN LOGIN");
          send("250 8BITMIME");
        } else if (verb === "HELO") send("250 recording.smtp.test");
        else if (verb === "AUTH") {
          const [, mechanism, initial] = line.split(" ");
          if (mechanism?.toUpperCase() === "PLAIN" && initial) {
            const [, username = "", password = ""] = Buffer.from(initial, "base64").toString().split("\0");
            auth = { username, password };
            send("235 ok");
          } else if (mechanism?.toUpperCase() === "LOGIN") {
            state = "auth-login-user";
            send("334 VXNlcm5hbWU6");
          } else send("504 unsupported");
        } else if (verb === "MAIL") {
          from = address(line);
          to = [];
          send("250 ok");
        } else if (verb === "RCPT") {
          to.push(address(line));
          send("250 ok");
        } else if (verb === "DATA") {
          state = "data";
          send("354 go ahead");
        } else if (verb === "RSET") {
          from = "";
          to = [];
          send("250 ok");
        } else if (verb === "QUIT") {
          send("221 bye");
          socket.end();
        } else send("250 ok");
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    host: "127.0.0.1",
    port,
    messages,
    to: (address) => messages.filter((m) => m.to.includes(address)),
    failing: () => failures,
    failNext(count) {
      failures = count;
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function address(line: string): string {
  return /<([^>]*)>/.exec(line)?.[1] ?? "";
}

function decode(from: string, to: string[], auth: Mail["auth"], raw: string): Mail {
  const split = raw.indexOf("\r\n\r\n");
  const head = raw.slice(0, split).replace(/\r\n[ \t]+/g, " ");
  const body = raw.slice(split + 4);
  const headers = new Map<string, string>();
  for (const line of head.split("\r\n")) {
    const colon = line.indexOf(":");
    headers.set(line.slice(0, colon).trim().toLowerCase(), decodeWords(line.slice(colon + 1).trim()));
  }
  const encoding = headers.get("content-transfer-encoding")?.toLowerCase();
  const text =
    encoding === "base64"
      ? Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8")
      : encoding === "quoted-printable"
        ? quotedPrintable(body)
        : body;
  return { from, to, auth, headers, subject: headers.get("subject") ?? "", text: text.replace(/\r\n/g, "\n"), raw };
}

function quotedPrintable(body: string): string {
  const bytes = body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex: string) => `%${hex}`);
  return decodeURIComponent(bytes.replace(/%(?![0-9A-F]{2})/gi, "%25"));
}

/** RFC 2047 encoded words (`=?UTF-8?Q?...?=`, `=?UTF-8?B?...?=`). */
function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([QB])\?([^?]*)\?=/gi, (_, _charset: string, kind: string, text: string) =>
      kind.toUpperCase() === "B"
        ? Buffer.from(text, "base64").toString("utf8")
        : quotedPrintable(text.replace(/_/g, " ")),
    );
}
