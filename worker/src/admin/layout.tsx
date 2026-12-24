// The frame of every panel page: the ink menu, whose band bears Kısa's wordmark over a field of
// short arcs, and who is signed in; the dialogs that the script shares (a confirmation and a secret
// shown once); and the notice of what was just done.

import type { FC, PropsWithChildren } from "hono/jsx";
import type { Session } from "../core/admin";
import { VERSION } from "../version";
import { CSS_PATH, ICON_PATH, JS_PATH } from "./assets";
import { Icon, type IconName } from "./icons";
import { Avatar, Chip, Copy } from "./ui";

type Area = "apps" | "admins" | "audit";

function areaOf(path: string): Area {
  if (path.startsWith("/admins")) return "admins";
  if (path.startsWith("/audit")) return "audit";
  return "apps";
}

export function roleName(role: string): string {
  return role === "owner" ? "Owner" : "Admin";
}

const NavLink: FC<{ href: string; area: Area; current: Area; label: string; icon: IconName }> = ({ href, area, current, label, icon }) => (
  <a href={href} aria-current={area === current ? "page" : undefined}>
    <Icon name={icon} />
    <span>{label}</span>
  </a>
);

/** Kısa's mark, two points joined by a short arc, and its name. */
const Wordmark: FC<{ href?: string }> = ({ href }) => {
  const inner = (
    <>
      <svg viewBox="0 0 36 24" aria-hidden="true" focusable="false">
        <path class="mark-arc" d="M5 19A13 13 0 0 1 31 19" />
        <circle cx="5" cy="19" r="3" />
        <circle cx="31" cy="19" r="3" />
      </svg>
      <span lang="tr">Kısa</span>
    </>
  );
  return href ? (
    <a class="wordmark" href={href}>
      {inner}
    </a>
  ) : (
    <span class="wordmark">{inner}</span>
  );
};

const Side: FC<{ session: Session; current: Area }> = ({ session, current }) => (
  <header class="side">
    <div class="brand">
      <Wordmark href="/" />
    </div>
    <nav class="nav" aria-label="Main">
      <NavLink href="/" area="apps" current={current} label="Apps" icon="apps" />
      {session.admin.role === "owner" && <NavLink href="/admins" area="admins" current={current} label="Administrators" icon="people" />}
      <NavLink href="/audit" area="audit" current={current} label="Audit log" icon="history" />
    </nav>
    <div class="who">
      <Avatar id={session.admin.id} name={session.admin.name} />
      <div class="who-text">
        <span class="who-name">
          {session.admin.name} <Chip>{roleName(session.admin.role)}</Chip>
        </span>
        <span class="who-email">{session.email}</span>
      </div>
      <a class="signout" href="/cdn-cgi/access/logout">
        <Icon name="signout" />
        <span>Sign out</span>
      </a>
      <p class="version">Kısa {VERSION}</p>
    </div>
  </header>
);

/** Asks before something that can't be undone; the script fills it from the form's data-confirm. */
const ConfirmDialog: FC = () => (
  <dialog id="confirm" class="dlg confirm" aria-labelledby="confirm-title" aria-describedby="confirm-text">
    <form method="dialog">
      <div class="dlg-head">
        <span class="dlg-mark" aria-hidden="true">
          <Icon name="alert" />
        </span>
        <h1 id="confirm-title">Are you sure?</h1>
      </div>
      <p class="dlg-lede" id="confirm-text"></p>
      <div class="dlg-foot">
        <button type="submit" value="" class="btn" autofocus>
          Cancel
        </button>
        <button type="submit" value="ok" class="btn danger solid" id="confirm-ok">
          Continue
        </button>
      </div>
    </form>
  </dialog>
);

/** A key or a sealed link's address, shown once. It closes only by its own button. */
const SecretDialog: FC = () => (
  <dialog id="secret" class="dlg secret" aria-labelledby="secret-title" aria-describedby="secret-text" closedby="none">
    <div class="dlg-art" aria-hidden="true">
      <span class="dlg-art-icon">
        <Icon name="key" />
      </span>
    </div>
    <div class="dlg-head">
      <h1 id="secret-title">Copy it now</h1>
    </div>
    <p class="dlg-lede" id="secret-text">
      It won't be shown again.
    </p>
    <div class="dlg-body">
      <code id="secret-value" class="secret-value"></code>
    </div>
    <div class="dlg-foot">
      <Copy text="" label="Copy" />
      <a class="btn primary" id="secret-done" href="/">
        Done
      </a>
    </div>
  </dialog>
);

/** What was just done ("Key revoked."), after the page that follows the change has loaded. */
const Toast: FC = () => (
  <div class="toast" id="toast">
    <Icon name="tick" class="tick" />
    <p id="flash" role="status" aria-live="polite"></p>
    <button type="button" class="btn quiet icon" id="toast-close" aria-label="Dismiss">
      <Icon name="close" />
    </button>
  </div>
);

export const Layout: FC<PropsWithChildren<{ title: string; session: Session | null; path?: string }>> = ({ title, session, path = "/", children }) => (
  <html lang="en-GB">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <meta name="color-scheme" content="light dark" />
      <title>{`${title} – Kısa`}</title>
      <link rel="icon" type="image/svg+xml" href={ICON_PATH} />
      <link rel="stylesheet" href={CSS_PATH} />
      <script src={JS_PATH} defer></script>
    </head>
    <body>
      <a class="skip" href="#main">
        Skip to content
      </a>
      {session ? (
        <div class="shell">
          <Side session={session} current={areaOf(path)} />
          <main id="main" class="main">
            {children}
          </main>
        </div>
      ) : (
        <div class="lone">
          <div class="brand">
            <Wordmark />
          </div>
          <main id="main" class="main">
            {children}
          </main>
        </div>
      )}
      {session && (
        <>
          <Toast />
          <ConfirmDialog />
          <SecretDialog />
        </>
      )}
    </body>
  </html>
);

export const Message: FC<{ title: string; text: string }> = ({ title, text }) => (
  <div class="message">
    <h1>{title}</h1>
    <p>{text}</p>
  </div>
);
