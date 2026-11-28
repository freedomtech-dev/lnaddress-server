import { expect, test } from "vitest";
import { checkPermittedMethods, DENIED_EXAMPLES } from "./permissions.js";

test("a minimal read-only connection is accepted", () => {
  expect(checkPermittedMethods(["get_info", "make_invoice", "lookup_invoice"]).ok)
    .toBe(true);
  expect(checkPermittedMethods(["make_invoice"]).ok).toBe(true);
});

test("a real wallet's receive-only preset is accepted", () => {
  // Alby's "invoice-only" connection, verified against a live wallet. The
  // original allowlist rejected this, which meant no ordinary recipient could
  // be registered at all.
  const albyInvoiceOnly = [
    "get_info",
    "make_invoice",
    "lookup_invoice",
    "make_hold_invoice",
    "settle_hold_invoice",
    "cancel_hold_invoice",
    "get_budget",
  ];
  const result = checkPermittedMethods(albyInvoiceOnly);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.methods).toContain("make_hold_invoice");
  }
});

test("anything that can spend or read history is rejected", () => {
  // This is the boundary the check actually defends.
  for (const method of DENIED_EXAMPLES) {
    const result = checkPermittedMethods(["make_invoice", method]);
    expect(result.ok, method).toBe(false);
    if (!result.ok) {
      expect(result.disallowed, method).toEqual([method]);
    }
  }
});

test("a spend scope is rejected even alongside the whole allowed set", () => {
  const result = checkPermittedMethods([
    "get_info",
    "make_invoice",
    "lookup_invoice",
    "make_hold_invoice",
    "settle_hold_invoice",
    "cancel_hold_invoice",
    "get_budget",
    "pay_invoice",
  ]);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.disallowed).toEqual(["pay_invoice"]);
  }
});

test("every disallowed scope is reported, deduplicated and sorted", () => {
  const result = checkPermittedMethods([
    "make_invoice",
    "pay_invoice",
    "get_balance",
    "pay_invoice",
  ]);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.disallowed).toEqual(["get_balance", "pay_invoice"]);
  }
});

test("method names are compared case- and whitespace-insensitively", () => {
  expect(checkPermittedMethods([" MAKE_INVOICE ", "Lookup_Invoice"]).ok).toBe(true);
  expect(checkPermittedMethods([" Pay_Invoice ", "make_invoice"]).ok).toBe(false);
});

test("a connection that cannot make invoices is rejected", () => {
  const result = checkPermittedMethods(["get_info", "lookup_invoice"]);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.reason).toContain("make_invoice");
  }
});

test("an unusable or missing method list fails closed", () => {
  for (const value of [undefined, null, [], {}, "make_invoice", 42, [null], ["  "]]) {
    expect(checkPermittedMethods(value).ok, JSON.stringify(value ?? null)).toBe(false);
  }
});
