import type { Validation } from "./types.ts";

export type DnsAnswer = {
  nxdomain: boolean;
  mx: boolean;
  address: boolean;
  error?: string;
};

const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function emailSyntax(value: string): { ok: boolean; domain: string; reason: string } {
  const email = value.trim();
  if (!email) return { ok: false, domain: "", reason: "The address is empty." };
  if (email.length > 254 || !EMAIL.test(email)) return { ok: false, domain: "", reason: "The address is malformed." };
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  if (domain.endsWith(".invalid")) return { ok: false, domain, reason: "The domain cannot exist." };
  return { ok: true, domain, reason: "" };
}

export async function validateEmail(value: string, lookup: (domain: string) => Promise<DnsAnswer>): Promise<Validation> {
  const syntax = emailSyntax(value);
  if (!syntax.ok) return { status: "invalid", reason: syntax.reason };
  const dns = await lookup(syntax.domain);
  if (dns.error) return { status: "unverified", reason: "The domain check did not complete. The mailbox was not verified." };
  if (dns.nxdomain) return { status: "invalid", reason: "The domain does not exist." };
  if (dns.mx) return { status: "valid", reason: "Syntax and mail server checks passed. The mailbox itself was not probed." };
  if (dns.address) return { status: "unverified", reason: "The domain exists, but it has no MX record. The mailbox was not verified." };
  return { status: "invalid", reason: "The domain has no mail server." };
}

export async function lookupDns(domain: string): Promise<DnsAnswer> {
  const query = async (type: "MX" | "A" | "AAAA") => {
    const response = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}`);
    if (!response.ok) throw new Error(`DNS lookup failed (${response.status}).`);
    return (await response.json()) as { Status?: number; Answer?: unknown[] };
  };
  try {
    const mx = await query("MX");
    if (mx.Status === 3) return { nxdomain: true, mx: false, address: false };
    if ((mx.Answer?.length ?? 0) > 0) return { nxdomain: false, mx: true, address: true };
    const host = await query("A");
    if (host.Status === 3) return { nxdomain: true, mx: false, address: false };
    return { nxdomain: false, mx: false, address: (host.Answer?.length ?? 0) > 0 };
  } catch (error) {
    return {
      nxdomain: false,
      mx: false,
      address: false,
      error: error instanceof Error ? error.message : "DNS lookup failed.",
    };
  }
}

export function sampleLookup(domain: string): DnsAnswer {
  const name = domain.toLowerCase().replace(/\.$/, "");
  if (name === "mailbox-unknown.example") return { nxdomain: false, mx: false, address: true };
  if (name.endsWith(".invalid")) return { nxdomain: true, mx: false, address: false };
  if (name === "example.com" || name.endsWith(".example")) return { nxdomain: false, mx: true, address: true };
  return { nxdomain: true, mx: false, address: false };
}
