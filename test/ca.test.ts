import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";
import { afterAll, describe, expect, it } from "vitest";
import { CertificateAuthority } from "../src/engine/ca";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "traffy-ca-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function handshake(ca: CertificateAuthority, servername: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const server = tls.createServer({ SNICallback: (n, cb) => cb(null, ca.secureContext(n)) }, (s) => s.end());
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      const client = tls.connect({ host: "127.0.0.1", port, servername, ca: ca.pem }, () => {
        server.close();
        resolve(client);
      });
      client.on("error", (e) => {
        server.close();
        reject(e);
      });
    });
  });
}

describe("CertificateAuthority", () => {
  const ca = new CertificateAuthority(dir);

  it("creates a self-signed EC root and reloads the same one", () => {
    const cert = new crypto.X509Certificate(ca.der);
    expect(cert.ca).toBe(true);
    expect(cert.subject).toContain("CN=Traffy Root CA");
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(new CertificateAuthority(dir).sha1).toBe(ca.sha1);
  });

  it("issues leaf certificates the root verifies", () => {
    const leaf = new crypto.X509Certificate(ca.leafCertificate("api.example.com"));
    const root = new crypto.X509Certificate(ca.der);
    expect(leaf.verify(root.publicKey)).toBe(true);
    expect(leaf.checkIssued(root)).toBe(true);
    expect(leaf.checkHost("api.example.com")).toBe("api.example.com");
    expect(leaf.ca).toBe(false);
    const ip = new crypto.X509Certificate(ca.leafCertificate("::1"));
    expect(ip.checkIP("::1")).toBe("::1");
    expect(new crypto.X509Certificate(ca.leafCertificate("10.1.2.3")).checkIP("10.1.2.3")).toBe("10.1.2.3");
  });

  it("completes a verified TLS handshake for a hostname", async () => {
    const socket = await handshake(ca, "secure.example.org");
    expect(socket.authorized).toBe(true);
    socket.destroy();
  });

  it("regenerates a different root", () => {
    const before = ca.sha1;
    ca.regenerate();
    expect(ca.sha1).not.toBe(before);
  });
});
