"use client";

import { Badge, Button, Dialog, EmptyState, Select, TextField, toast } from "@gharbasket/ui";
import { parseAsString, useQueryState } from "nuqs";
import { useRef, useState, useTransition } from "react";
import { PageHead, TABLE, TD, TD_ACT, TH } from "@/components/admin/Page.jsx";
import { deletionBody, supportReply, VERIFIED_BY_OPTIONS } from "@/lib/account-deletion.js";
import { formatPhone, lastSeenLabel, maskPhone, tenDigits } from "@/lib/admin/format.js";
import { shortDate } from "@/lib/dates.js";
import { formatRupees } from "@/lib/money.js";
import { initialsOf } from "@/lib/session.js";
import { grantRole, removeRole, scheduleDeletion } from "./actions.js";

/** @typedef {import("@/lib/admin/types.js").AdminUser} AdminUser */
/** @typedef {import("@/lib/admin/types.js").UserRole} UserRole */
/**
 * What the page found out. `unavailable`: the lookup (GET /v1/admin/users, a @proposal not in the contract yet)
 * has not shipped, so only giving a role by number works.
 * @typedef {{ kind: "staff", people: AdminUser[] } | { kind: "found", person: AdminUser } | { kind: "none" }
 *   | { kind: "invalid" } | { kind: "unavailable" }} Lookup
 */

const STATUS_LABEL = /** @type {Record<string, string>} */ ({
  verified: "Verified",
  applied: "Applied",
  kyc_pending: "KYC pending",
  suspended: "Suspended",
});

const ROLE_LABEL = /** @type {Record<string, string>} */ ({
  customer: "Customer",
  admin: "Admin",
  hub_manager: "Hub manager",
  franchise_owner: "Franchise owner",
  ngo_coordinator: "NGO coordinator",
  catalog_editor: "Catalog editor",
  captain: "Captain",
  kitchen_partner: "Kitchen partner",
  rider: "Rider",
  packer: "Packer",
});
/** The roles an admin gives and removes here; the rest come through Partners and KYC. */
const STAFF = ["admin", "hub_manager", "franchise_owner", "ngo_coordinator", "catalog_editor"];
const ROLE_OPTIONS = STAFF.map((value) => ({ value, label: ROLE_LABEL[value] }));
const NEEDS_HUB = ["hub_manager", "franchise_owner"];

/** What the person will see from their next sign-in. @param {string} role @param {string} hub */
function effect(role, hub) {
  if (role === "admin") return "They'll see every console page from their next sign-in.";
  if (role === "hub_manager")
    return `They'll see the Hub pages for ${hub} from their next sign-in.`;
  if (role === "franchise_owner")
    return `They'll see the Franchise pages for ${hub} from their next sign-in.`;
  if (role === "catalog_editor")
    return "They'll see the Catalog and Prices pages from their next sign-in.";
  return "They'll see the NGO hand-offs from their next sign-in.";
}

/**
 * Users and roles: look someone up by mobile number and give or remove staff roles. The number is
 * shown in full only for the person the admin just looked up; lists show it masked. There is no
 * Aadhaar in this data (M1 does not hold it).
 * @param {{ phone: string, lookup: Lookup, hubs: { id: string, name: string }[], now: number }} props
 */
export function UsersView({ phone, lookup, hubs, now }) {
  const [, setPhone] = useQueryState("phone", parseAsString.withOptions({ shallow: false }));
  const [text, setText] = useState(phone);
  const [problem, setProblem] = useState(lookup.kind === "invalid" ? INVALID : "");
  const [pickedId, setPickedId] = useState(/** @type {string | null} */ (null));

  function find() {
    if (text.trim() === "") {
      setProblem("");
      return void setPhone(null);
    }
    const digits = tenDigits(text);
    if (!digits) return setProblem(INVALID);
    setProblem("");
    void setPhone(digits);
  }

  const digits = tenDigits(phone);
  // Without the lookup there is nobody to show, but the number is enough to give a role.
  const limited = lookup.kind === "unavailable" && digits ? digits : null;
  const found =
    lookup.kind === "found"
      ? lookup.person
      : limited
        ? /** @type {AdminUser} */ ({
            id: limited,
            name: "This person",
            phone_e164: `+91${limited}`,
            locale: "en-IN",
            last_seen_at: null,
            roles: [],
          })
        : null;
  const person =
    found ??
    (lookup.kind === "staff" ? lookup.people.find((p) => p.id === pickedId) : null) ??
    null;

  return (
    <>
      <PageHead title="Users and roles" />
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          find();
        }}
      >
        <TextField
          label="Find by mobile number"
          type="tel"
          prefix="+91"
          placeholder="98000 01008"
          value={text}
          onChange={setText}
          isInvalid={!!problem}
          errorMessage={problem}
          className="max-w-80 min-w-64 flex-1"
        />
        <Button type="submit">Find</Button>
        {phone && (
          <Button
            variant="quiet"
            onPress={() => {
              setText("");
              setProblem("");
              void setPhone(null);
            }}
          >
            Show staff
          </Button>
        )}
      </form>

      {lookup.kind === "unavailable" && (
        <p
          role="status"
          className="rounded-md border border-line bg-surface px-3.5 py-3 text-sm leading-5"
        >
          The list of staff and the lookup by number are not available yet; they need an endpoint
          that has not shipped. You can still give a role: enter the person’s mobile number and
          press Find.
        </p>
      )}

      {lookup.kind === "none" && (
        <EmptyState
          title="No one with that number"
          body="People appear here after they sign in for the first time. Check the number and search again."
        />
      )}

      {person && (
        <PersonCard
          key={person.id}
          person={person}
          fullPhone={found !== null}
          limited={limited !== null}
          hubs={hubs}
          now={now}
          onBack={found ? null : () => setPickedId(null)}
        />
      )}

      {lookup.kind === "staff" && !person && (
        <StaffList people={lookup.people} onPick={setPickedId} />
      )}
    </>
  );
}

const INVALID = "Enter a 10-digit mobile number, like 98000 01008.";

/**
 * The staff today, with a way into each person's roles.
 * @param {{ people: AdminUser[], onPick: (id: string) => void }} props
 */
function StaffList({ people, onPick }) {
  if (people.length === 0)
    return (
      <EmptyState
        title="No staff yet"
        body="Find someone by mobile number to give them a staff role."
      />
    );
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-[17px] leading-6 font-bold">Staff today</h2>
      <div className="overflow-x-auto rounded-md border border-line bg-bg">
        <table className={TABLE}>
          <caption className="sr-only">People with staff roles</caption>
          <thead>
            <tr>
              <th className={TH}>Person</th>
              <th className={TH}>Mobile</th>
              <th className={TH}>Staff roles</th>
              <th className={TH}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.id}>
                <td className={`${TD} font-semibold`}>{p.name}</td>
                <td className={`${TD} whitespace-nowrap text-fg-secondary`}>
                  {maskPhone(p.phone_e164)}
                </td>
                <td className={TD}>
                  <div className="flex flex-wrap gap-1.5">
                    {p.roles
                      .filter((r) => STAFF.includes(r.role))
                      .map((r) => (
                        <Badge key={r.id} tone="outline">
                          {ROLE_LABEL[r.role]}
                          {r.scope_label ? ` · ${r.scope_label}` : ""}
                        </Badge>
                      ))}
                  </div>
                </td>
                <td className={TD_ACT}>
                  <Button
                    variant="quiet"
                    aria-label={`Manage roles for ${p.name}`}
                    onPress={() => onPick(p.id)}
                  >
                    Manage roles
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * One person: who they are, their roles, and the buttons to give or remove a staff role.
 * @param {{ person: AdminUser, fullPhone: boolean, limited: boolean, hubs: { id: string, name: string }[], now: number, onBack: (() => void) | null }} props
 * `limited`: only the number is known (the lookup is not available), so there is no role list
 */
function PersonCard({ person, fullPhone, limited, hubs, now, onBack }) {
  const [giving, setGiving] = useState(false);
  const [role, setRole] = useState("franchise_owner");
  const [hub, setHub] = useState(hubs[0]?.id ?? "");
  const [, run] = useTransition();
  const key = useRef(/** @type {string | null} */ (null));
  const first = person.name.split(" ")[0];
  const hubName = hubs.find((h) => h.id === hub)?.name ?? "this hub";
  const needsHub = NEEDS_HUB.includes(role);
  // An NGO coordinator is tied to an NGO, which the console cannot pick yet.
  const needsNgo = role === "ngo_coordinator";

  function give() {
    run(async () => {
      key.current ??= crypto.randomUUID();
      const result = await grantRole(key.current, {
        phone: person.phone_e164,
        role,
        hubId: needsHub ? hub : null,
      });
      if (!result.ok) {
        toast(result.message);
        return;
      }
      key.current = null;
      const label = `${/^[aeiou]/i.test(ROLE_LABEL[role]) ? "an" : "a"} ${ROLE_LABEL[role].toLowerCase()}`;
      // The grant has no id, so there is nothing to Undo with: a mistake is removed from the person's card.
      // A number that has never signed in gets a pending grant (202): the role applies at their first sign-in.
      toast(
        result.data.status === "pending"
          ? `${limited ? "They" : first} will become ${label} when they first sign in`
          : `${limited ? "They are" : `${first} is`} now ${label}`,
      );
    });
  }

  /** @param {UserRole} r */
  function remove(r) {
    run(async () => {
      const result = await removeRole(r.id);
      if (!result.ok) {
        toast(result.message);
        return;
      }
      toast(`${ROLE_LABEL[r.role]} role removed from ${first}`, {
        action: {
          label: "Undo",
          onClick: () =>
            void grantRole(crypto.randomUUID(), {
              phone: person.phone_e164,
              role: r.role,
              hubId: r.scope_id,
            }),
        },
      });
    });
  }

  return (
    <section
      className="flex flex-col gap-3 rounded-md border border-line p-5"
      aria-label={person.name}
    >
      {onBack && (
        <Button variant="quiet" onPress={onBack} className="-ml-4 self-start">
          Back to all staff
        </Button>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="grid size-11 place-items-center rounded-full bg-info-soft font-bold text-info"
          >
            {initialsOf(person.name)}
          </span>
          <div className="flex flex-col">
            <h2 className="text-[17px] leading-6 font-bold">{person.name}</h2>
            <span className="text-sm leading-5 text-fg-secondary">
              {fullPhone ? formatPhone(person.phone_e164) : maskPhone(person.phone_e164)}
              {limited
                ? ""
                : ` · ${LANGUAGE[person.locale]} · ${lastSeenLabel(person.last_seen_at, now)}`}
            </span>
          </div>
        </div>
        <Button variant="primary" onPress={() => setGiving(true)}>
          Give a staff role
        </Button>
      </div>

      {limited ? (
        <p className="text-sm leading-5 text-fg-secondary">
          Their current roles can’t be listed yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Roles of {person.name}</caption>
            <thead>
              <tr>
                <th className={TH}>Role</th>
                <th className={TH}>Where</th>
                <th className={TH}>Status</th>
                <th className={TH}>Given by</th>
                <th className={TH}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {person.roles.map((r) => (
                <tr key={r.id}>
                  <td className={`${TD} font-semibold`}>{ROLE_LABEL[r.role] ?? r.role}</td>
                  <td className={TD}>{r.scope_label ?? "—"}</td>
                  <td className={TD}>
                    <Badge tone={r.status === "verified" ? "primary" : "accent"}>
                      {STATUS_LABEL[r.status] ?? r.status}
                    </Badge>
                  </td>
                  <td className={`${TD} text-fg-secondary`}>{r.given_by}</td>
                  <td className={TD_ACT}>
                    {STAFF.includes(r.role) && (
                      <Button
                        variant="quiet"
                        aria-label={`Remove ${ROLE_LABEL[r.role]} role from ${person.name}`}
                        onPress={() => remove(r)}
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-sm leading-5 text-fg-secondary">
        Role changes take effect at the person's next sign-in and are saved to the audit log.
        Captains, cooks, riders and packers get their roles through Partners and KYC, not here.
      </p>

      {!limited && <DeleteAccount person={person} />}

      <Dialog
        title={`Give ${limited ? "this person" : person.name} a staff role?`}
        confirmLabel="Give role"
        cancelLabel="Cancel"
        isOpen={giving}
        onOpenChange={setGiving}
        onConfirm={
          needsNgo ? () => toast("Giving the NGO coordinator role is not available yet.") : give
        }
      >
        <div className="flex flex-col gap-3">
          <Select
            label="Role"
            options={ROLE_OPTIONS}
            value={role}
            onChange={(v) => {
              key.current = null; // another choice is another request, so it needs another key
              setRole(v);
            }}
          />
          {needsHub && (
            <Select
              label="For hub"
              options={hubs.map((h) => ({ value: h.id, label: h.name }))}
              value={hub}
              onChange={(v) => {
                key.current = null;
                setHub(v);
              }}
            />
          )}
          <span className="text-sm leading-5">
            {needsNgo
              ? "An NGO coordinator is tied to an NGO, and picking one is not available yet."
              : effect(role, hubName)}
          </span>
        </div>
      </Dialog>
    </section>
  );
}

/**
 * "Delete this account", for someone who asked support because they cannot use the app (M1 §3.5). The same
 * deletion as the app's, without the OTP: the admin records how support checked the request came from the
 * person's own number. The app can't tell them (every device is signed out), so the page gives a reply to send.
 * @param {{ person: AdminUser }} props
 */
function DeleteAccount({ person }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [verifiedBy, setVerifiedBy] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState(
    /** @type {{ message: string, duties: string[] } | null} */ (null),
  );
  const [scheduled, setScheduled] = useState(
    /** @type {import("./actions.js").DeletionScheduled | null} */ (null),
  );
  const [pending, run] = useTransition();
  const key = useRef(/** @type {string | null} */ (null));
  const hasStaffRole = person.roles.some((r) => STAFF.includes(r.role));

  /** Any change to the request is another request, so it needs another key. @param {(v: string) => void} set */
  const edit = (set) => (/** @type {string} */ v) => {
    key.current = null;
    set(v);
  };

  function review() {
    const made = deletionBody({ reason, verifiedBy, note });
    setRefusal(null);
    if ("error" in made) return setErrors(made.error);
    setErrors({});
    setConfirming(true);
  }

  function confirm() {
    const made = deletionBody({ reason, verifiedBy, note });
    if (!("body" in made)) return;
    run(async () => {
      key.current ??= crypto.randomUUID();
      const result = await scheduleDeletion(key.current, person.id, made.body);
      if (!result.ok) return setRefusal(result);
      setScheduled(result.data);
    });
  }

  if (scheduled) {
    const reply = supportReply(scheduled);
    return (
      <section
        aria-label="Account deletion"
        className="flex flex-col gap-2 border-t border-line pt-4"
      >
        <h3 className="font-bold">Deletion scheduled</h3>
        <p role="status" className="text-sm leading-5">
          {person.name}’s account will be deleted on {shortDate(scheduled.purge_on)}. They are
          signed out on every device.
          {scheduled.wallet_refund &&
            ` ${formatRupees(scheduled.wallet_refund.amount_paise)} is on its way back to their payment source.`}
        </p>
        <p className="text-sm leading-5 text-fg-secondary">
          The app can’t tell them, so reply to their email with this:
        </p>
        <blockquote className="rounded-md border border-line bg-surface px-3.5 py-3 text-sm leading-5">
          {reply}
        </blockquote>
        <Button
          className="self-start"
          onPress={() =>
            void navigator.clipboard.writeText(reply).then(
              () => toast("Reply copied"),
              () => toast("Couldn’t copy; select the text instead"),
            )
          }
        >
          Copy reply
        </Button>
      </section>
    );
  }

  if (person.status === "deleting")
    return (
      <p className="border-t border-line pt-4 text-sm leading-5 text-fg-secondary">
        This account is being deleted. They can keep it by signing in within 30 days of the request
        and choosing Keep my account.
      </p>
    );
  if (person.status && person.status !== "active") return null;

  return (
    <section
      aria-label="Account deletion"
      className="flex flex-col gap-3 border-t border-line pt-4"
    >
      {!open ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-prose text-sm leading-5 text-fg-secondary">
            {hasStaffRole
              ? "To delete this account on their request, remove their staff roles first."
              : "Someone who can’t use the app can ask us to delete their account. Do it here once you have checked the request came from their number."}
          </p>
          {!hasStaffRole && (
            <Button variant="danger" onPress={() => setOpen(true)}>
              Delete this account
            </Button>
          )}
        </div>
      ) : (
        <>
          <h3 className="font-bold">Delete this account on their request</h3>
          <p className="max-w-prose text-sm leading-5 text-fg-secondary">
            Call the number on this card (or have them message from it) and check they asked. Never
            ask for an OTP or UPI PIN.
          </p>
          <TextField
            label="Where the request came from"
            description="The ticket or the date of the email. No phone numbers or email addresses."
            value={reason}
            onChange={edit(setReason)}
            isInvalid={!!errors.reason}
            errorMessage={errors.reason}
            className="max-w-120"
          />
          <Select
            label="How you checked it was them"
            options={VERIFIED_BY_OPTIONS}
            value={verifiedBy}
            onChange={edit(setVerifiedBy)}
            placeholder="Choose one"
            error={errors.verifiedBy}
          />
          <TextField
            label="Note (optional)"
            value={note}
            onChange={edit(setNote)}
            isInvalid={!!errors.note}
            errorMessage={errors.note}
            className="max-w-120"
          />
          {refusal && (
            <div
              role="alert"
              className="rounded-md border border-danger bg-surface px-3.5 py-3 text-sm leading-5"
            >
              <p>{refusal.message}</p>
              {refusal.duties.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {refusal.duties.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" onPress={review} isDisabled={pending}>
              Delete this account
            </Button>
            <Button variant="quiet" onPress={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </>
      )}

      <Dialog
        title={`Delete ${person.name}’s account?`}
        confirmLabel="Delete account"
        cancelLabel="Cancel"
        tone="danger"
        isOpen={confirming}
        onOpenChange={setConfirming}
        onConfirm={confirm}
      >
        They are signed out on every device now, and their wallet balance goes back to where they
        paid from. The account is deleted after 30 days unless they sign in and choose Keep my
        account.
      </Dialog>
    </section>
  );
}

const LANGUAGE = /** @type {Record<string, string>} */ ({
  "en-IN": "English",
  "hi-IN": "Hindi",
  "mr-IN": "Marathi",
});
