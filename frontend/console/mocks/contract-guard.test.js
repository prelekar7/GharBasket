// The mock contract guard (mocks/contract.js): what the API refuses, the guard refuses, and every mock test goes
// through it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { http } from "msw";
import { catalogHandlers } from "./catalog.js";
import {
  ContractViolation,
  contractProblem,
  contractResponse,
  getResponse,
  invalidOnPurpose,
  operationOf,
} from "./contract.js";
import { problem } from "./util.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRODUCT = "/v1/admin/products/0199b000-0000-7000-8000-000000000001";

/** @param {string} method @param {string} path @param {{ body?: unknown, headers?: Record<string, string> }} [options] */
const request = (method, path, { body, headers = {} } = {}) =>
  new Request(`http://mock.gharbasket.local${path}`, {
    method,
    headers: {
      "x-gb-role": "admin",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("every test that calls the mocks goes through the guard, never msw's getResponse", () => {
  /** @param {string} dir @returns {string[]} */
  const tests = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules" || e.name.startsWith(".")
        ? []
        : e.isDirectory()
          ? tests(join(dir, e.name))
          : e.name.endsWith(".test.js")
            ? [join(dir, e.name)]
            : [],
    );
  const direct = ["lib", "mocks", "app"]
    .flatMap((d) => tests(join(ROOT, d)))
    .filter((f) =>
      /import\s*\{[^}]*\bgetResponse\b[^}]*\}\s*from\s*"msw"/.test(readFileSync(f, "utf8")),
    )
    .map((f) => relative(ROOT, f));
  assert.deepEqual(direct, [], "import getResponse from mocks/contract.js instead");
});

test("a request is matched to its operation by method and the most specific path", () => {
  assert.equal(
    operationOf("PATCH", PRODUCT)?.operation.template,
    "/v1/admin/products/{product_id}",
  );
  assert.equal(
    operationOf("GET", `${PRODUCT}/history`)?.operation.template,
    "/v1/admin/products/{product_id}/history",
  );
  assert.equal(operationOf("GET", "/v1/not-in-the-contract"), null);
});

test("If-Match and Idempotency-Key are required where the operation declares them (428, 400)", async () => {
  assert.deepEqual(await contractProblem(request("PATCH", PRODUCT, { body: { active: false } })), {
    status: 428,
    code: "request.precondition_required",
    title: "Send If-Match with the ETag from your last read.",
    errors: [],
    operation: "PATCH /v1/admin/products/{product_id}",
  });
  const noKey = await contractProblem(
    request("POST", "/v1/admin/slots", {
      body: {
        hub_id: "0199a000-0000-7000-8000-000000000001",
        label: "x",
        start: "07:00",
        end: "09:00",
        capacity: 1,
      },
    }),
  );
  assert.equal(noKey?.status, 400);
  assert.equal(noKey?.code, "request.idempotency_key_required");
});

test("the body is checked against the schema: closed objects, required fields, types, enums, nested $refs", async () => {
  const found = await contractProblem(
    request("PATCH", PRODUCT, {
      headers: { "if-match": '"1"' },
      body: {
        category: "leafy-greens",
        synonyms: [{ lang: "fr", term: "épinard" }],
        active: "yes",
      },
    }),
  );
  assert.equal(found?.status, 422);
  assert.equal(found?.code, "request.invalid");
  const locs = found?.errors.map((e) => `${e.loc.join(".")}:${e.type}`) ?? [];
  assert.ok(locs.includes("body.category:extra_forbidden"), locs.join());
  assert.ok(locs.includes("body.synonyms.0.lang:enum"), locs.join());
  assert.ok(locs.includes("body.active:type"), locs.join());
  assert.equal(
    await contractProblem(
      request("PATCH", PRODUCT, { headers: { "if-match": '"1"' }, body: { active: false } }),
    ),
    null,
  );
});

test("path and query parameters: formats, ranges, and a query parameter the operation does not take", async () => {
  const path = await contractProblem(request("GET", "/v1/admin/products/bhindi"));
  assert.deepEqual(
    path?.errors.map((e) => e.loc),
    [["path", "product_id"]],
  );
  const query = await contractProblem(request("GET", "/v1/admin/products?limit=500&sort=name"));
  assert.deepEqual(
    query?.errors.map((e) => e.loc),
    [
      ["query", "limit"],
      ["query", "sort"],
    ],
  );
  assert.equal(
    await contractProblem(request("GET", "/v1/admin/products?active=false&limit=100")),
    null,
  );
});

test("a request outside the contract (a proposal) is not checked", async () => {
  assert.equal(
    await contractProblem(request("POST", "/v1/hubs/x/proposal-thing", { body: { a: 1 } })),
    null,
  );
});

test("in tests a violation throws with every field; invalidOnPurpose lets it reach the mock", async () => {
  const bad = () =>
    getResponse(
      catalogHandlers,
      request("PATCH", PRODUCT, { headers: { "if-match": '"1"' }, body: { step: 5 } }),
    );
  await assert.rejects(bad, (/** @type {unknown} */ e) => {
    assert.ok(e instanceof ContractViolation);
    assert.match(e.message, /PATCH \/v1\/admin\/products\/\{product_id\} would answer 422/);
    assert.match(e.message, /body\.step: /);
    return true;
  });
  const response = await invalidOnPurpose(bad);
  assert.equal(response?.status, 422);
  await assert.rejects(
    invalidOnPurpose(() => getResponse(catalogHandlers, request("GET", "/v1/categories"))),
    /every request inside meets the API contract/,
  );
});

test("contractResponse answers like the API: problem+json with the field errors", async () => {
  const response = await contractResponse(request("PATCH", PRODUCT, { body: { active: false } }));
  assert.equal(response?.status, 428);
  assert.equal(response?.headers.get("content-type"), "application/problem+json");
  assert.equal(
    (await /** @type {Response} */ (response).json()).code,
    "request.precondition_required",
  );
  assert.equal(await contractResponse(request("GET", "/v1/categories")), null);
  // the handlers the guard steps aside for are plain msw handlers
  const echo = http.get("*/v1/categories", () => problem(418, "x.y", "z"));
  assert.equal((await getResponse([echo], request("GET", "/v1/categories")))?.status, 418);
});
