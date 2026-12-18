import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";
import * as der from "./der";

export const CA_COMMON_NAME = "Traffy Root CA";
/** What the app was called before it became Traffy; its certificates are cleaned up too. */

const OID = {
  cn: "2.5.4.3",
  o: "2.5.4.10",
  ou: "2.5.4.11",
  ecdsaSha256: "1.2.840.10045.4.3.2",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  subjectAltName: "2.5.29.17",
  authorityKeyId: "2.5.29.35",
  subjectKeyId: "2.5.29.14",
  serverAuth: "1.3.6.1.5.5.7.3.1",
};

const DAY = 86_400_000;

function name(attrs: [string, string][]): Buffer {
  return der.seq(...attrs.map(([o, v]) => der.set(der.seq(der.oid(o), der.utf8(v)))));
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return der.seq(der.oid(id), ...(critical ? [der.bool(true)] : []), der.octets(value));
}

function serial(): Buffer {
  const b = crypto.randomBytes(16);
  b[0] = (b[0] & 0x7f) | 0x01;
  return b;
}

/** SHA-1 of the public key bits, as RFC 5280 suggests for key identifiers. */
function keyId(publicKey: crypto.KeyObject): Buffer {
  const spki = publicKey.export({ type: "spki", format: "der" });
  const bits = der.contentOf(der.children(spki)[1]).subarray(1);
  return crypto.createHash("sha1").update(bits).digest();
}

function ipBytes(host: string): Buffer | null {
  const kind = net.isIP(host);
  if (kind === 4) return Buffer.from(host.split(".").map(Number));
  if (kind !== 6) return null;
  let h = host;
  let tail: number[] = [];
  const v4 = h.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    tail = v4[1].split(".").map(Number);
    h = h.slice(0, -v4[1].length) + "0:0";
  }
  const [head, rest] = h.split("::");
  const a = head ? head.split(":") : [];
  const b = rest !== undefined && rest ? rest.split(":") : [];
  const groups = [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || "0", 16), i * 2));
  if (tail.length) out.set(tail, 12);
  return out;
}

function sign(tbs: Buffer, key: crypto.KeyObject): Buffer {
  const signature = crypto.sign("sha256", tbs, key);
  return der.seq(tbs, der.seq(der.oid(OID.ecdsaSha256)), der.bitString(signature));
}

function toPem(certDer: Buffer): string {
  const b64 = certDer.toString("base64").replace(/(.{64})/g, "$1\n");
  return `-----BEGIN CERTIFICATE-----\n${b64.trimEnd()}\n-----END CERTIFICATE-----\n`;
}

function pemToDer(pem: string): Buffer {
  return Buffer.from(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64");
}

/** Root CA that signs a certificate for each decrypted host (EC P-256). */
export class CertificateAuthority {
  readonly certPath: string;
  private readonly keyPath: string;
  private caKey!: crypto.KeyObject;
  private caDer!: Buffer;
  private caSubject!: Buffer;
  private caKeyId!: Buffer;
  private readonly leaf = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  private readonly leafKeyPem = this.leaf.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  private readonly leafSpki = this.leaf.publicKey.export({ type: "spki", format: "der" });
  private readonly leafKeyId = keyId(this.leaf.publicKey);
  private contexts = new Map<string, tls.SecureContext>();

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.certPath = path.join(dir, "traffy-ca.pem");
    this.keyPath = path.join(dir, "traffy-ca.key.pem");
    if (!this.load()) this.regenerate();
  }

  private load(): boolean {
    try {
      const pem = fs.readFileSync(this.certPath, "utf8");
      const key = crypto.createPrivateKey(fs.readFileSync(this.keyPath, "utf8"));
      this.use(pemToDer(pem), key);
      return true;
    } catch {
      return false;
    }
  }

  private use(certDer: Buffer, key: crypto.KeyObject): void {
    const tbs = der.children(certDer)[0];
    const fields = der.children(tbs);
    const offset = fields[0][0] === 0xa0 ? 1 : 0;
    this.caDer = certDer;
    this.caKey = key;
    this.caSubject = fields[4 + offset];
    this.caKeyId = keyId(crypto.createPublicKey(key));
    this.contexts.clear();
  }

  /** Creates a new root. The old one stays in the OS trust store until removed. */
  regenerate(): void {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const subject = name([
      [OID.cn, CA_COMMON_NAME],
      [OID.o, "Traffy"],
      [OID.ou, `Generated on ${os.hostname()}`],
    ]);
    const now = Date.now();
    const tbs = der.seq(
      der.explicit(0, der.integer(2)),
      der.integer(serial()),
      der.seq(der.oid(OID.ecdsaSha256)),
      subject,
      der.seq(der.time(new Date(now - DAY)), der.time(new Date(now + 3650 * DAY))),
      subject,
      publicKey.export({ type: "spki", format: "der" }),
      der.explicit(
        3,
        der.seq(
          extension(OID.basicConstraints, true, der.seq(der.bool(true), der.integer(0))),
          // keyCertSign (bit 5) + cRLSign (bit 6)
          extension(OID.keyUsage, true, der.bitString(Buffer.from([0x06]), 1)),
          extension(OID.subjectKeyId, false, der.octets(keyId(publicKey)))
        )
      )
    );
    const certDer = sign(tbs, privateKey);
    fs.writeFileSync(this.certPath, toPem(certDer));
    fs.writeFileSync(this.keyPath, privateKey.export({ type: "pkcs8", format: "pem" }) as string, { mode: 0o600 });
    try {
      fs.chmodSync(this.keyPath, 0o600);
    } catch {
      /* Windows */
    }
    this.use(certDer, privateKey);
  }

  get pem(): string {
    return toPem(this.caDer);
  }

  get der(): Buffer {
    return this.caDer;
  }

  /** Upper-case hex without separators, what OS trust tools print. */
  get sha1(): string {
    return crypto.createHash("sha1").update(this.caDer).digest("hex").toUpperCase();
  }

  get expires(): number {
    return new Date(new crypto.X509Certificate(this.caDer).validTo).getTime();
  }

  /** DER of a leaf certificate for `host`, signed by the root. */
  leafCertificate(host: string): Buffer {
    const ip = ipBytes(host);
    const san = ip ? der.implicit(7, ip) : der.implicit(2, Buffer.from(host, "ascii"));
    const now = Date.now();
    const tbs = der.seq(
      der.explicit(0, der.integer(2)),
      der.integer(serial()),
      der.seq(der.oid(OID.ecdsaSha256)),
      this.caSubject,
      // Apple rejects leaf certificates valid for more than 398 days.
      der.seq(der.time(new Date(now - 2 * DAY)), der.time(new Date(now + 360 * DAY))),
      name([[OID.cn, host.slice(0, 64)]]),
      this.leafSpki,
      der.explicit(
        3,
        der.seq(
          extension(OID.basicConstraints, true, der.seq()),
          // digitalSignature (bit 0)
          extension(OID.keyUsage, true, der.bitString(Buffer.from([0x80]), 7)),
          extension(OID.extKeyUsage, false, der.seq(der.oid(OID.serverAuth))),
          extension(OID.subjectAltName, false, der.seq(san)),
          extension(OID.authorityKeyId, false, der.seq(der.implicit(0, this.caKeyId))),
          extension(OID.subjectKeyId, false, der.octets(this.leafKeyId))
        )
      )
    );
    return sign(tbs, this.caKey);
  }

  /** TLS context presenting a certificate for `host`; cached per host. */
  secureContext(host: string): tls.SecureContext {
    const key = host.toLowerCase();
    let ctx = this.contexts.get(key);
    if (!ctx) {
      ctx = tls.createSecureContext({ key: this.leafKeyPem, cert: toPem(this.leafCertificate(key)) });
      if (this.contexts.size > 2000) this.contexts.clear();
      this.contexts.set(key, ctx);
    }
    return ctx;
  }

  deleteFiles(): void {
    for (const f of [this.certPath, this.keyPath]) fs.rmSync(f, { force: true });
  }
}
