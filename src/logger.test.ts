import { afterEach, expect, test } from "vitest";
import { logger, parseLogLevel, setLogLevel, shortenPath } from "./logger.js";

/** Captures what actually reaches stdout/stderr. */
function captureConsole(run: () => void): string[] {
  const lines: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  try {
    run();
  } finally {
    console.log = log;
    console.error = error;
  }
  return lines;
}

afterEach(() => setLogLevel("INFO"));

test("INFO is the default and DEBUG is filtered", () => {
  expect(parseLogLevel(undefined)).toBe("INFO");
  expect(parseLogLevel("nonsense")).toBe("INFO");
  setLogLevel("INFO");
  const lines = captureConsole(() => {
    logger.debug("hidden", {});
    logger.info("shown", {});
  });
  expect(lines.length).toBe(1);
  expect(JSON.parse(lines[0])).toMatchObject({ level: "INFO", msg: "shown" });
});

test("OFF silences every level", () => {
  setLogLevel(parseLogLevel("off"));
  const lines = captureConsole(() => {
    logger.debug("d", {});
    logger.info("i", {});
    logger.warn("w", {});
    logger.error("e", {});
  });
  expect(lines).toEqual([]);
});

test("legacy level names are understood", () => {
  expect(parseLogLevel("warning")).toBe("WARN");
  expect(parseLogLevel("CRITICAL")).toBe("ERROR");
  expect(parseLogLevel("debug")).toBe("DEBUG");
});

test("sealed connections are shortened in logged paths", () => {
  const blob = "A".repeat(160);
  expect(shortenPath(`/lnurlp/alice/${blob}/callback`)).toBe(
    "/lnurlp/alice/AAAAAAAA…/callback",
  );
  expect(shortenPath("/admin/check")).toBe("/admin/check");
});
