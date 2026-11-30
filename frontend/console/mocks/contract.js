// The mock contract guard (test only): every request a test sends to the MSW mocks is checked against the real API's
// contract, backend/api/openapi.json, before a handler sees it. A mock that accepts what the API refuses lets a broken
// screen pass its tests (the November contract audit found six), so the guard refuses it the way the API would:
//
// - an operation that declares `If-Match` answers 428 `request.precondition_required` without one, and one that declares
//   `Idempotency-Key` answers 400 `request.idempotency_key_required` (both are optional in the schema but always
//   required at run time: platform/etag.py, platform/idempotency.py);
// - path and query parameters are checked against their schemas, and a query parameter the operation does not declare
//   is refused (the API ignores it silently, which hides a filter that does nothing);
// - the JSON body is validated against the requestBody schema ($refs resolved; additionalProperties false, required,
//   types, enums, patterns, formats, ranges), as 422 `request.invalid` with `errors: [{ loc, message, type }]`.
//
// In tests `getResponse` throws a ContractViolation naming the operation and every field, so the test fails loudly. A
// test that sends an invalid request on purpose, to test a mock's own errors, wraps that call in `invalidOnPurpose(() => ...)`.
// Paths and methods the contract does not have (a @proposal endpoint) are not checked.
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { getResponse as mswGetResponse } from "msw";
import { problem } from "./util.js";

/** @typedef {import("msw").RequestHandler} RequestHandler */
/** @typedef {{ loc: (string | number)[], message: string, type: string }} ProblemItem */

const SPEC = JSON.parse(
  readFileSync(new URL("../../../backend/api/openapi.json", import.meta.url), "utf8"),
);
const SCHEMAS = "openapi-schemas";

/** The spec with `#/components/schemas/X` refs pointing at one registered schema. @param {unknown} node @returns {any} */
function rebased(node) {
  if (Array.isArray(node)) return node.map(rebased);
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node).map(([k, v]) => [
      k,
      k === "$ref" && typeof v === "string"
        ? v.replace("#/components/schemas/", `${SCHEMAS}#/$defs/`)
        : rebased(v),
    ]),
  );
}

// Formats as pydantic accepts them (a time may leave out seconds; a date-time may leave out the zone).
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i;
const ajv = new Ajv2020({ strict: false, allErrors: true, validateSchema: false });
ajv.addFormat("uuid", /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i);
ajv.addFormat("date", DATE);
ajv.addFormat("time", TIME);
ajv.addFormat("date-time", (s) => {
  const [date, time] = s.split(/[T ]/);
  return DATE.test(date ?? "") && TIME.test(time ?? "");
});
ajv.addSchema({ $id: SCHEMAS, $defs: rebased(SPEC.components.schemas) });

/** @type {Map<object, import("ajv").ValidateFunction>} */
const compiled = new Map();
/** @param {object} schema */
function validator(schema) {
  let v = compiled.get(schema);
  if (!v) {
    v = ajv.compile(rebased(schema));
    compiled.set(schema, v);
  }
  return v;
}

/**
 * @typedef {{ template: string, method: string, op: any, pattern: RegExp, names: string[], literals: number }} Operation
 * @type {Operation[]}
 */
const OPERATIONS = Object.entries(SPEC.paths).flatMap(([template, ops]) => {
  const names = [...template.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  const pattern = new RegExp(
    `^${template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{[^}]+\\?\}/g, "([^/]+)")}$`,
  );
  const literals = template.split("/").filter((s) => s && !s.startsWith("{")).length;
  return Object.entries(/** @type {Record<string, any>} */ (ops))
    .filter(([method]) => ["get", "post", "put", "patch", "delete"].includes(method))
    .map(([method, op]) => ({
      template,
      method: method.toUpperCase(),
      op,
      pattern,
      names,
      literals,
    }));
});

/**
 * The operation of the contract a request is for: the path template with the most fixed segments that matches.
 * @param {string} method @param {string} path
 * @returns {{ operation: Operation, params: Record<string, string> } | null}
 */
export function operationOf(method, path) {
  let best = null;
  for (const operation of OPERATIONS) {
    if (operation.method !== method) continue;
    const m = operation.pattern.exec(path);
    if (m && (!best || operation.literals > best.operation.literals))
      best = {
        operation,
        params: Object.fromEntries(
          operation.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]),
        ),
      };
  }
  return best;
}

/** A parameter's schema without its `| null`. @param {any} schema */
function nonNull(schema) {
  const options = schema?.anyOf?.filter((/** @type {any} */ s) => s.type !== "null");
  return options?.length === 1 ? options[0] : schema;
}

/**
 * A query or path value as the API reads it: numbers and booleans from text.
 * @param {any} schema @param {string[]} values
 * @returns {unknown}
 */
function coerce(schema, values) {
  const s = nonNull(schema);
  if (s?.type === "array") return values.map((v) => /** @type {unknown} */ (coerce(s.items, [v])));
  const [v] = values;
  if (s?.type === "integer" || s?.type === "number")
    return v.trim() !== "" && !Number.isNaN(Number(v)) ? Number(v) : v;
  if (s?.type === "boolean") return v === "true" ? true : v === "false" ? false : v;
  return v;
}

/** Ajv's errors as the API's 422 items under `where` ("body", "query", "path"). @param {import("ajv").ErrorObject[]} errors @param {(string | number)[]} where */
function itemsOf(errors, where) {
  return errors
    .filter((e) => !["anyOf", "oneOf", "if"].includes(e.keyword))
    .map((e) => {
      const loc = [
        ...where,
        ...e.instancePath
          .split("/")
          .slice(1)
          .map((p) => (/^\d+$/.test(p) ? Number(p) : p.replace(/~1/g, "/").replace(/~0/g, "~"))),
      ];
      if (e.keyword === "required") loc.push(e.params.missingProperty);
      if (e.keyword === "additionalProperties") loc.push(e.params.additionalProperty);
      const type =
        e.keyword === "required"
          ? "missing"
          : e.keyword === "additionalProperties"
            ? "extra_forbidden"
            : e.keyword;
      return { loc, message: e.message ?? "Not valid", type };
    });
}

/**
 * What the API answers instead of running the operation: 428, 400 or 422 with its problem, or null when the request
 * meets the contract (or is not in it).
 * @param {Request} request
 * @returns {Promise<{ status: number, code: string, title: string, errors: ProblemItem[], operation: string } | null>}
 */
export async function contractProblem(request) {
  const url = new URL(request.url);
  const found = operationOf(request.method, url.pathname);
  if (!found) return null;
  const { operation, params } = found;
  const name = `${operation.method} ${operation.template}`;
  const declared = /** @type {any[]} */ (operation.op.parameters ?? []);
  const header = (/** @type {string} */ n) =>
    declared.some((p) => p.in === "header" && p.name.toLowerCase() === n);

  if (header("if-match") && !request.headers.has("if-match"))
    return {
      status: 428,
      code: "request.precondition_required",
      title: "Send If-Match with the ETag from your last read.",
      errors: [],
      operation: name,
    };
  if (header("idempotency-key") && !request.headers.has("idempotency-key"))
    return {
      status: 400,
      code: "request.idempotency_key_required",
      title: "This request needs an Idempotency-Key header.",
      errors: [],
      operation: name,
    };

  /** @type {ProblemItem[]} */
  const errors = [];
  for (const p of declared) {
    if (p.in === "header" && p.required && !request.headers.has(p.name))
      errors.push({ loc: ["header", p.name], message: "Field required", type: "missing" });
    if (p.in === "path" && params[p.name] !== undefined) {
      const v = validator(p.schema);
      if (!v(coerce(p.schema, [params[p.name]])))
        errors.push(...itemsOf(v.errors ?? [], ["path", p.name]));
    }
    if (p.in === "query") {
      const values = url.searchParams.getAll(p.name);
      if (values.length === 0) {
        if (p.required)
          errors.push({ loc: ["query", p.name], message: "Field required", type: "missing" });
        continue;
      }
      const v = validator(p.schema);
      if (!v(coerce(p.schema, values))) errors.push(...itemsOf(v.errors ?? [], ["query", p.name]));
    }
  }
  const known = new Set(declared.filter((p) => p.in === "query").map((p) => p.name));
  for (const key of new Set(url.searchParams.keys()))
    if (!known.has(key))
      errors.push({
        loc: ["query", key],
        message: `${name} takes no query parameter ${key}`,
        type: "extra_forbidden",
      });

  const text = request.body ? await request.clone().text() : "";
  const content = operation.op.requestBody?.content?.["application/json"];
  if (text && !content) {
    errors.push({ loc: ["body"], message: `${name} takes no JSON body`, type: "extra_forbidden" });
  } else if (content) {
    if (!text) {
      if (operation.op.requestBody.required)
        errors.push({ loc: ["body"], message: "Field required", type: "missing" });
    } else {
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        errors.push({ loc: ["body"], message: "JSON decode error", type: "json_invalid" });
      }
      if (body !== undefined) {
        const v = validator(content.schema);
        if (!v(body)) errors.push(...itemsOf(v.errors ?? [], ["body"]));
      }
    }
  }
  return errors.length
    ? {
        status: 422,
        code: "request.invalid",
        title: "Request validation failed",
        errors,
        operation: name,
      }
    : null;
}

/** The test sending a request that breaks the contract on purpose. */
export class ContractViolation extends Error {
  /** @param {NonNullable<Awaited<ReturnType<typeof contractProblem>>>} found */
  constructor(found) {
    const fields = found.errors.map((e) => `  ${e.loc.join(".")}: ${e.message} (${e.type})`);
    super(
      `The mock request breaks the API contract: ${found.operation} would answer ${found.status} ${found.code}` +
        (fields.length ? `\n${fields.join("\n")}` : "") +
        "\nFix the request (or the console code it copies). A test that means to send it wraps the call in invalidOnPurpose(() => ...).",
    );
    this.name = "ContractViolation";
    this.problem = found;
  }
}

/** Set while a test sends invalid requests on purpose: how many it sent. @type {AsyncLocalStorage<{ sent: number }>} */
const onPurpose = new AsyncLocalStorage();

/**
 * Runs `send` with the guard stepped aside, for a test that sends a request breaking the contract on purpose (to test a
 * mock's own refusal). It fails when nothing inside broke the contract, so an opt-out never outlives its reason.
 * @template T
 * @param {() => Promise<T>} send
 * @returns {Promise<T>}
 */
export async function invalidOnPurpose(send) {
  const seen = { sent: 0 };
  const result = await onPurpose.run(seen, send);
  if (seen.sent === 0)
    throw new Error(
      "invalidOnPurpose: every request inside meets the API contract; remove the opt-out.",
    );
  return result;
}

/**
 * The guard as a response: the problem the API would answer, or null. For a dev server that should refuse like the API.
 * @param {Request} request
 * @returns {Promise<Response | null>}
 */
export async function contractResponse(request) {
  const found = await contractProblem(request);
  return found
    ? problem(
        found.status,
        found.code,
        found.title,
        found.errors.length ? { errors: found.errors } : {},
      )
    : null;
}

/**
 * msw's `getResponse` behind the guard: every mock test sends its requests through this, never through msw directly
 * (contract-guard.test.js checks). A request that breaks the contract throws a ContractViolation.
 * @param {RequestHandler[]} handlers
 * @param {Request} request
 */
export async function getResponse(handlers, request) {
  const found = await contractProblem(request);
  const purpose = onPurpose.getStore();
  if (found && purpose) purpose.sent++;
  else if (found) {
    throw new ContractViolation(found);
  }
  return mswGetResponse(handlers, request);
}
