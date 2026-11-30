// Test-time contract guard (M0): every request the mock API answers in a test is first checked
// against the real API contract, backend/api/openapi.json, for the operation it matches. The mocks
// are our own copy of the API and can drift from it; this makes a request the real API would refuse
// fail the test instead of passing against a lenient mock.
//
// Checked: the operation exists (path and method); path parameters; query parameters (unknown ones
// and required ones, and their values); the headers the API's shared dependencies refuse without
// (Idempotency-Key: 400, If-Match: 428; openapi.json marks them optional because the dependency
// reads them as `Header(None)` and answers itself); and the JSON body against the requestBody schema
// ($refs resolved, additionalProperties: false, required, types, enums, bounds, patterns, formats).
//
// On a mismatch the request is answered the way the API would (problem+json 422, 400, 428, 404 or
// 405), the mismatch is printed, and the test fails in afterEach (test/setup.js) naming the field.
// A test that sends a bad request on purpose (to test the mock's own refusal) calls
// `skipContractGuard()` first.
import Ajv2020 from "ajv/dist/2020.js";
import openapi from "../../../../backend/api/openapi.json";

/**
 * Not in openapi.json, so never checked:
 * - `/v1/mandates*`: UPI Autopay mandates (M5 §3.7) are behind `VITE_FEATURE_AUTOPAY` and have no
 *   contract yet; the mock is a proposal. Remove this when the API ships them.
 * - `POST /v1/dev/razorpay/pay`: a real API route for developer machines and tests only, left out
 *   of the schema on purpose (billing/router.py `include_in_schema=False`).
 */
const UNCHECKED = [/^\/v1\/mandates(\/|$)/, /^\/v1\/dev\/razorpay\/pay$/];

/** @type {any} */
const spec = openapi;

/**
 * Moves `#/components/schemas/X` refs to `openapi#/$defs/X` (or `#/$defs/X` inside the defs).
 * @param {unknown} node @param {string} prefix @returns {any}
 */
function rebase(node, prefix) {
  if (Array.isArray(node)) return node.map((/** @type {unknown} */ n) => rebase(n, prefix));
  if (!node || typeof node !== "object") return node;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] =
      k === "$ref" && typeof v === "string"
        ? v.replace("#/components/schemas/", `${prefix}#/$defs/`)
        : rebase(v, prefix);
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

// strict: false because OpenAPI 3.1 schemas carry keywords JSON Schema validation doesn't define
// (`discriminator` with a `mapping`, which Ajv's own discriminator does not support; the oneOf
// it sits on is still checked).
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
ajv.addFormat("uuid", UUID);
ajv.addFormat("date", DATE);
ajv.addFormat("time", TIME);
ajv.addFormat("date-time", DATE_TIME);
ajv.addSchema({ $id: "openapi", $defs: rebase(spec.components.schemas, "") });

/** @typedef {{ template: string, segments: string[], method: string, op: any }} Operation */
/** @type {Operation[]} */
const operations = Object.entries(spec.paths).flatMap(([template, item]) =>
  Object.entries(/** @type {Record<string, any>} */ (item))
    .filter(([method]) => ["get", "post", "put", "patch", "delete"].includes(method))
    .map(([method, op]) => ({ template, segments: template.split("/"), method, op })),
);

/** @type {Map<unknown, import("ajv").ValidateFunction>} */
const compiled = new Map();
/** @param {unknown} schema */
function validator(schema) {
  let v = compiled.get(schema);
  if (!v) {
    v = ajv.compile(/** @type {object} */ (rebase(schema, "openapi")));
    compiled.set(schema, v);
  }
  return v;
}

/**
 * The operation for a path: the template with the same segments, literal segments first
 * (`/v1/households/me` before `/v1/households/{household_id}`).
 * @param {string} path
 */
function match(path) {
  const parts = path.split("/");
  let best =
    /** @type {{ template: string, params: Record<string, string>, literal: number } | null} */ (
      null
    );
  for (const template of Object.keys(spec.paths)) {
    const segs = template.split("/");
    if (segs.length !== parts.length) continue;
    /** @type {Record<string, string>} */
    const params = {};
    let literal = 0;
    let ok = true;
    for (let i = 0; i < segs.length && ok; i++) {
      const name = segs[i].match(/^\{(.+)\}$/)?.[1];
      if (name) params[name] = decodeURIComponent(parts[i]);
      else if (segs[i] === parts[i]) literal++;
      else ok = false;
    }
    if (ok && (!best || literal > best.literal)) best = { template, params, literal };
  }
  return best;
}

/** A query or path value as the type its schema asks for, the way FastAPI reads it. @param {string} raw @param {any} schema */
function coerce(raw, schema) {
  const types = [schema.type, ...(schema.anyOf ?? []).map((/** @type {any} */ s) => s.type)];
  if ((types.includes("integer") || types.includes("number")) && /^-?\d+(\.\d+)?$/.test(raw))
    return Number(raw);
  if (types.includes("boolean") && ["true", "false", "1", "0"].includes(raw))
    return raw === "true" || raw === "1";
  return raw;
}

/** @typedef {{ loc: (string | number)[], message: string, type: string }} FieldProblem */

/** Ajv errors as FastAPI-style field problems under `where`. @param {import("ajv").ErrorObject[]} errors @param {(string | number)[]} where @returns {FieldProblem[]} */
function problems(errors, where) {
  // anyOf/oneOf also report every branch; the branch errors say what is wrong, so keep those.
  const useful = errors.filter((e) => !["anyOf", "oneOf", "if"].includes(e.keyword));
  return (useful.length ? useful : errors).map((e) => {
    const loc = [
      ...where,
      ...e.instancePath
        .split("/")
        .slice(1)
        .map((p) => (/^\d+$/.test(p) ? Number(p) : p.replaceAll("~1", "/").replaceAll("~0", "~"))),
    ];
    if (e.keyword === "additionalProperties") loc.push(e.params.additionalProperty);
    if (e.keyword === "required") loc.push(e.params.missingProperty);
    const message =
      e.keyword === "additionalProperties"
        ? "Extra inputs are not permitted"
        : e.keyword === "required"
          ? "Field required"
          : `${e.message}${e.params?.allowedValues ? ` ${JSON.stringify(e.params.allowedValues)}` : ""}`;
    return { loc, message, type: e.keyword };
  });
}

/** @param {number} status @param {string} code @param {string} detail @param {FieldProblem[]} [errors] */
const problem = (status, code, detail, errors) =>
  new Response(
    JSON.stringify({
      type: `urn:gharbasket:problem:${code}`,
      title: "Contract guard",
      status,
      code,
      detail,
      ...(errors ? { errors } : {}),
    }),
    { status, headers: { "content-type": "application/problem+json" } },
  );

/**
 * Checks one request against openapi.json. Resolves to null when it matches the contract, else to
 * `{ response, summary }`: the API's answer and a one-line description of what is wrong.
 * @param {Request} request
 * @returns {Promise<{ response: Response, summary: string } | null>}
 */
export async function checkRequest(request) {
  const url = new URL(request.url);
  const at = url.pathname.indexOf("/v1/");
  // Only the API: presigned storage PUTs and other origins are not part of the contract.
  if (at < 0) return null;
  const path = url.pathname.slice(at);
  if (UNCHECKED.some((re) => re.test(path))) return null;
  const method = request.method.toLowerCase();
  const name = `${request.method} ${path}`;
  const found = match(path);
  if (!found)
    return {
      response: problem(404, "http.404", "Not Found"),
      summary: `${name}: no such path in openapi.json`,
    };
  const operation = operations.find((o) => o.template === found.template && o.method === method);
  if (!operation)
    return {
      response: problem(405, "http.405", "Method Not Allowed"),
      summary: `${name}: ${found.template} has no ${request.method} in openapi.json`,
    };
  const { op } = operation;
  const label = `${request.method} ${found.template}`;
  /** @type {any[]} */
  const parameters = op.parameters ?? [];

  /** @type {FieldProblem[]} */
  const errors = [];
  for (const p of parameters.filter((x) => x.in === "path")) {
    const v = validator(p.schema);
    if (!v(coerce(found.params[p.name] ?? "", p.schema)))
      errors.push(...problems(v.errors ?? [], ["path", p.name]));
  }
  const query = parameters.filter((x) => x.in === "query");
  for (const key of new Set(url.searchParams.keys())) {
    const p = query.find((x) => x.name === key);
    if (!p) {
      errors.push({ loc: ["query", key], message: "Unknown query parameter", type: "unknown" });
      continue;
    }
    const v = validator(p.schema);
    if (!v(coerce(/** @type {string} */ (url.searchParams.get(key)), p.schema)))
      errors.push(...problems(v.errors ?? [], ["query", key]));
  }
  for (const p of query.filter((x) => x.required && !url.searchParams.has(x.name)))
    errors.push({ loc: ["query", p.name], message: "Field required", type: "missing" });

  const rb = op.requestBody;
  const text = await request.clone().text();
  if (rb) {
    const schema = rb.content?.["application/json"]?.schema;
    if (!text) {
      if (rb.required) errors.push({ loc: ["body"], message: "Field required", type: "missing" });
    } else if (schema) {
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        errors.push({ loc: ["body"], message: "JSON decode error", type: "json_invalid" });
      }
      if (body !== undefined) {
        const v = validator(schema);
        if (!v(body)) errors.push(...problems(v.errors ?? [], ["body"]));
      }
    }
  } else if (text && text !== "{}") {
    // FastAPI ignores it, but the app thinks it is sending something the API never reads.
    errors.push({ loc: ["body"], message: "This operation takes no body", type: "no_body" });
  }
  if (errors.length)
    return {
      response: problem(422, "request.invalid", "The request is not valid.", errors),
      summary: `${label}: ${errors.map((e) => `${e.loc.join(".")}: ${e.message}`).join("; ")}`,
    };

  // The shared dependencies answer before the endpoint runs (platform/idempotency.py, etag.py).
  const declared = (/** @type {string} */ h) =>
    parameters.some((x) => x.in === "header" && x.name.toLowerCase() === h);
  const key = request.headers.get("idempotency-key");
  if (declared("idempotency-key")) {
    if (key == null)
      return {
        response: problem(400, "request.idempotency_key_required", "Send an Idempotency-Key."),
        summary: `${label}: header Idempotency-Key missing`,
      };
    if (!(key.length >= 1 && key.length <= 255 && /^[\x20-\x7e]+$/.test(key)))
      return {
        response: problem(400, "request.idempotency_key_invalid", "Bad Idempotency-Key."),
        summary: `${label}: header Idempotency-Key invalid (${key})`,
      };
  }
  if (declared("if-match") && request.headers.get("if-match") == null)
    return {
      response: problem(428, "request.precondition_required", "Send If-Match."),
      summary: `${label}: header If-Match missing`,
    };
  return null;
}

/** Mismatches seen in the current test, read and cleared by test/setup.js. @type {string[]} */
export const violations = [];
/** Requests left that the guard lets through unchecked: Infinity for the rest of the test. */
let skipped = 0;

/**
 * For a test that sends a request the API would refuse on purpose, to check the mock's own
 * answer: the next `requests` requests go to the mock unchecked (all of the rest of the test when
 * left out). Prefer a count, so the test's good requests stay checked, and say why next to it.
 * @param {number} [requests]
 */
export function skipContractGuard(requests = Number.POSITIVE_INFINITY) {
  skipped = requests;
}

/** Called by test/setup.js before and after each test. @returns {string[]} the mismatches of that test */
export function takeViolations() {
  skipped = 0;
  return violations.splice(0);
}

/**
 * The hook mocks/index.js calls before a mock answers: the API's refusal when the request breaks
 * the contract (recorded for setup.js to fail the test), else null so the mock answers.
 * @param {Request} request
 */
export async function guardRequest(request) {
  if (!new URL(request.url).pathname.includes("/v1/")) return null; // not counted as skipped
  if (skipped > 0) {
    skipped--;
    return null;
  }
  const found = await checkRequest(request);
  if (!found) return null;
  violations.push(found.summary);
  console.error(`[contract guard] ${found.summary}`);
  return found.response;
}
