// IndexedDB for Dexie (the outbox), and a clean slate for the localStorage-backed mocks.
import "fake-indexeddb/auto";
import { afterEach, beforeEach } from "vitest";
import { guardRequest, takeViolations } from "./contractGuard.js";

// Every request the mock API answers is checked against backend/api/openapi.json first
// (contractGuard.js); mocks/index.js calls this hook.
Object.assign(globalThis, { __gbContractGuard: guardRequest });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  takeViolations();
});

afterEach(() => {
  const seen = takeViolations();
  if (seen.length)
    throw new Error(
      `Request(s) the real API would refuse (backend/api/openapi.json):\n- ${seen.join("\n- ")}\n` +
        "Fix the app code (or the mock data). A test that sends a bad request on purpose calls skipContractGuard().",
    );
});
