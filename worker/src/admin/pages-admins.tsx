// The administrators: a card for each person, with the emails they sign in with, their role and
// access, and what they created; each change through a dialog.

import type { FC } from "hono/jsx";
import type { AdminRow, Session } from "../core/admin";
import { Icon } from "./icons";
import { roleName } from "./layout";
import { revokeConfirm } from "./pages-apps";
import { ActButton, Avatar, Check, Chip, confirmWith, Dialog, DialogForm, Field, Note, Opens, PageHead, Time, Vh, withQuery } from "./ui";

export interface AdminListRow extends AdminRow {
  identities: { email: string; last_seen_at: number | null; last_idp_id: string | null }[];
}

export interface CreatedKey {
  id: string;
  app_id: string;
  label: string | null;
}

type Identity = AdminListRow["identities"][number];

/** A form id that is safe to use in an attribute: the email's characters, encoded. */
function emailId(prefix: string, a: AdminListRow, i: Identity): string {
  return `${prefix}-${a.id}-${encodeURIComponent(i.email).replaceAll("%", "_")}`;
}

const MoveDialog: FC<{ i: Identity; a: AdminListRow; others: AdminListRow[] }> = ({ i, a, others }) => {
  const id = emailId("move", a, i);
  return (
    <Dialog id={id} title="Move this email" lede={`${i.email} signs in as ${a.name} now. Choose who it should sign in as instead.`}>
      <DialogForm dialog={id} api={`/api/identities/${encodeURIComponent(i.email)}/move`} done="Email moved." submit="Move email">
        <Field id={`${id}-to`} label="Move to">
          <select id={`${id}-to`} name="admin_id" autofocus>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </Field>
      </DialogForm>
    </Dialog>
  );
};

const EmailRow: FC<{ i: Identity; a: AdminListRow; others: AdminListRow[]; own: boolean }> = ({ i, a, others, own }) => (
  <li class="email">
    <Icon name="mail" />
    <div class="email-text">
      <span class="lit">{i.email}</span>
      <span class="sub">
        {own ? (
          "You are signed in with this one"
        ) : (
          <>
            Last sign-in: <Time ms={i.last_seen_at} none="never" />
          </>
        )}
        {i.last_idp_id && <span class="lit idp"> via {i.last_idp_id}</span>}
      </span>
    </div>
    {!own && (
      <div class="email-actions">
        {others.length > 0 && (
          <Opens dialog={emailId("move", a, i)} class="btn small">
            <Icon name="move" />
            Move<Vh> {i.email}</Vh>
          </Opens>
        )}
        <ActButton
          api={`/api/identities/${encodeURIComponent(i.email)}`}
          method="DELETE"
          tone="danger"
          class="small"
          done="Email removed."
          confirm={confirmWith("Remove this email?", `${i.email} can't sign in as ${a.name} any more.`, "Remove email")}
        >
          <Icon name="trash" />
          Remove<Vh> {i.email}</Vh>
        </ActButton>
      </div>
    )}
    {!own && others.length > 0 && <MoveDialog i={i} a={a} others={others} />}
  </li>
);

const AddEmailDialog: FC<{ a: AdminListRow }> = ({ a }) => (
  <Dialog id={`add-email-${a.id}`} title="Add an email" lede={`Another email that ${a.name} signs in with. Add it to the Access policy for this host too.`}>
    <DialogForm dialog={`add-email-${a.id}`} api={`/api/admins/${a.id}/identities`} done="Email added." submit="Add email">
      <Field id={`add-${a.id}`} label="Email">
        <input id={`add-${a.id}`} name="email" type="email" required autocomplete="off" spellcheck={false} autofocus />
      </Field>
    </DialogForm>
  </Dialog>
);

const RoleDialog: FC<{ a: AdminListRow }> = ({ a }) => (
  <Dialog id={`role-${a.id}`} title="Role and access" lede={`What ${a.name} can do in this panel.`}>
    <DialogForm dialog={`role-${a.id}`} api={`/api/admins/${a.id}`} method="PATCH" done="Saved." submit="Save">
      <Field id={`role-${a.id}-role`} label="Role">
        <select id={`role-${a.id}-role`} name="role" autofocus>
          <option value="admin" selected={a.role === "admin"}>
            Admin: everything except managing administrators
          </option>
          <option value="owner" selected={a.role === "owner"}>
            Owner: everything
          </option>
        </select>
      </Field>
      <Check id={`disabled-${a.id}`} label="Disabled" hint="They can't use the panel. Keys they created keep working.">
        <input
          type="checkbox"
          id={`disabled-${a.id}`}
          name="disabled"
          checked={a.disabled_at !== null}
          aria-describedby={`disabled-${a.id}-hint`}
          data-confirm-on={`They can't use the panel until you enable them again. Keys they created keep working.`}
          data-confirm-title={`Disable ${a.name}?`}
          data-confirm-action="Disable"
        />
      </Check>
    </DialogForm>
  </Dialog>
);

const CreatedKeys: FC<{ keys: CreatedKey[] }> = ({ keys }) => (
  <details class="raw created-keys">
    <summary>
      Active keys they created ({keys.length})
    </summary>
    <p class="hint">If you disable them, revoke any key you don't trust.</p>
    <ul class="created-list">
      {keys.map((k) => (
        <li key={k.id}>
          <Icon name="key" />
          <span>
            <span class="strong">{k.label ?? "No label"}</span> <span class="lit soft">{k.id}</span>
            <span class="sub">
              App:{" "}
              <a href={`/apps/${k.app_id}/keys`} class="lit">
                {k.app_id}
              </a>
            </span>
          </span>
          <ActButton api={`/api/keys/${k.id}/revoke`} tone="danger" class="small" confirm={revokeConfirm(k)} done="Key revoked.">
            Revoke<Vh> key {k.id}</Vh>
          </ActButton>
        </li>
      ))}
    </ul>
  </details>
);

const Person: FC<{ a: AdminListRow; admins: AdminListRow[]; session: Session; keys: CreatedKey[]; apps: { id: string; name: string }[] }> = ({ a, admins, session, keys, apps }) => {
  const me = a.id === session.admin.id;
  const others = admins.filter((o) => o.id !== a.id);
  return (
    <article class={a.disabled_at ? "card person disabled" : "card person"} aria-labelledby={`admin-${a.id}`}>
      <header class="person-head">
        <Avatar id={a.id} name={a.name} />
        <div class="person-name">
          <h2 id={`admin-${a.id}`}>{a.name}</h2>
          <span class="lit soft">{a.id}</span>
        </div>
        <div class="person-chips">
          <Chip icon="user">{roleName(a.role)}</Chip>
          {a.disabled_at ? (
            <Chip icon="pause" tone="warn">
              Disabled
            </Chip>
          ) : null}
          {me && <Chip tone="on">You</Chip>}
        </div>
      </header>
      <h3 class="mini">Signs in with</h3>
      <ul class="emails">
        {a.identities.map((i) => (
          <EmailRow key={i.email} i={i} a={a} others={others} own={i.email === session.email} />
        ))}
      </ul>
      {apps.length > 0 && (
        <p class="person-apps">
          <Icon name="apps" />
          <span>
            Created{" "}
            {apps.map((app, n) => (
              <span key={app.id}>
                {n > 0 && ", "}
                <a href={`/apps/${app.id}`}>{app.name}</a>
              </span>
            ))}
          </span>
        </p>
      )}
      {keys.length === 0 ? <p class="person-apps soft">No active keys created by them.</p> : <CreatedKeys keys={keys} />}
      <footer class="person-foot">
        <Opens dialog={`add-email-${a.id}`} class="btn small">
          <Icon name="plus" />
          Add email<Vh> for {a.name}</Vh>
        </Opens>
        {me ? (
          <span class="hint">You can't change your own role or disable yourself; another owner can.</span>
        ) : (
          <Opens dialog={`role-${a.id}`} class="btn small">
            <Icon name="sliders" />
            Role and access<Vh> of {a.name}</Vh>
          </Opens>
        )}
        <a class="foot-link" href={withQuery("/audit", { actor: `admin:${a.id}` })}>
          <Icon name="history" />
          Audit log entries by {a.name}
        </a>
      </footer>
      <AddEmailDialog a={a} />
      {!me && <RoleDialog a={a} />}
    </article>
  );
};

const NewAdminDialog: FC = () => (
  <Dialog id="new-admin" title="Add an administrator" lede="Add each of their emails to the Access policy for this host too: this list alone doesn't let them through.">
    <DialogForm dialog="new-admin" api="/api/admins" done="Administrator added. Add their emails to the Access policy too." submit="Add administrator">
      <Field id="new-admin-name" label="Name">
        <input id="new-admin-name" name="name" required maxlength={80} autocomplete="off" autofocus />
      </Field>
      <Field id="new-admin-role" label="Role">
        <select id="new-admin-role" name="role">
          <option value="admin">Admin: everything except managing administrators</option>
          <option value="owner">Owner: everything</option>
        </select>
      </Field>
      <Field id="new-admin-emails" label="Emails they sign in with" hint="One per line.">
        <textarea id="new-admin-emails" name="emails" data-list required class="lit" spellcheck={false} aria-describedby="new-admin-emails-hint"></textarea>
      </Field>
    </DialogForm>
  </Dialog>
);

export const AdminsPage: FC<{
  admins: AdminListRow[];
  session: Session;
  keysBy: Map<string, CreatedKey[]>;
  appsBy: Map<string, { id: string; name: string }[]>;
}> = ({ admins, session, keysBy, appsBy }) => (
  <>
    <PageHead
      title="Administrators"
      actions={
        <Opens dialog="new-admin" class="btn primary">
          <Icon name="plus" />
          Add an administrator
        </Opens>
      }
    />
    <Note>
      <p>Adding someone here doesn't let them through Cloudflare Access. Add each of their emails to the Access policy for this host too.</p>
    </Note>
    <div class="people">
      {admins.map((a) => (
        <Person key={a.id} a={a} admins={admins} session={session} keys={keysBy.get(a.id) ?? []} apps={appsBy.get(a.id) ?? []} />
      ))}
    </div>
    <NewAdminDialog />
  </>
);
