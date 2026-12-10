// The pages a person sees while connecting Claude or ChatGPT:
//   /sign-in         sign in or create an account (email and password)
//   /select-company  pick the company the connection speaks for (step 07),
//                    shown only to someone in more than one company
//   /consent         approve or deny the app's access
// and one they open from a link an admin sends them:
//   /accept-invitation  join a company (step 07)
// and two for single sign-on (step 07, instruction 6):
//   /sso-setup   a company admin links the company's identity provider
//   /sso-result  where an SSO sign-in outside a connection ends up
//
// Better Auth redirects here with a SIGNED query string (oauth_query). The
// page sends that query back with the form, so Better Auth can carry on the
// OAuth flow it started, and replies with the next URL to go to.
//
// Plain HTML with a little script, no framework. Every value from the URL is
// shown with textContent, never as HTML, so a crafted link can't inject
// markup.

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: .8rem 0 .2rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .55rem 1rem; cursor: pointer; }
  .error { color: #b00020; min-height: 1.2rem; }
  .muted { color: #666; font-size: .9rem; }
  code { word-break: break-all; }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Stockroom</title><style>${STYLE}</style></head>
<body>${body}<script>${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Don't let another site frame these pages (clickjacking).
      "x-frame-options": "DENY",
      "content-security-policy": "frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

// Shared by both pages: POST JSON to a Better Auth endpoint with the signed
// OAuth query attached, then follow the URL it returns.
const POST_AND_FOLLOW = `
  const oauthQuery = location.search.slice(1);
  async function postAndFollow(path, body, errorEl) {
    errorEl.textContent = "";
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { errorEl.textContent = data.message || data.error_description || "Something went wrong. Try again."; return; }
    if (data.url) { location.href = data.url; return; }
    errorEl.textContent = "";
    document.body.innerHTML = "<h1>Done</h1><p>You're signed in. You can close this tab.</p>";
  }
`;

export function signInPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom</h1>
     <p class="muted">An app (such as Claude or ChatGPT) wants to connect to your Stockroom company.</p>
     <form id="f">
       <div id="nameRow" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
       <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password</label><input id="password" type="password" required minlength="10" autocomplete="current-password">
       <button id="submit" type="submit">Sign in</button>
       <p class="error" id="err" role="alert"></p>
     </form>
     <p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>
     <h2 style="font-size:1.1rem;margin-top:2rem">Or use your company's sign-in (SSO)</h2>
     <form id="sso">
       <label for="workEmail">Work email</label><input id="workEmail" type="email" required autocomplete="email">
       <button type="submit">Continue with SSO</button>
       <p class="error" id="ssoErr" role="alert"></p>
     </form>`,
    `${POST_AND_FOLLOW}
     let signingUp = false;
     const $ = (id) => document.getElementById(id);
     $("toggle").onclick = (e) => {
       e.preventDefault();
       signingUp = !signingUp;
       $("nameRow").hidden = !signingUp;
       $("submit").textContent = signingUp ? "Create account" : "Sign in";
       $("password").autocomplete = signingUp ? "new-password" : "current-password";
       $("toggle").textContent = signingUp ? "Already have an account? Sign in" : "New here? Create an account";
     };
     $("f").onsubmit = (e) => {
       e.preventDefault();
       const email = $("email").value, password = $("password").value;
       if (signingUp) {
         const name = $("name").value.trim() || email;
         postAndFollow("/api/auth/sign-up/email", { name, email, password }, $("err"));
       } else {
         postAndFollow("/api/auth/sign-in/email", { email, password }, $("err"));
       }
     };
     // Single sign-on: the email's domain picks the company's identity
     // provider. The signed OAuth query travels along, so after the IdP the
     // connection carries on where it left off.
     $("sso").onsubmit = (e) => {
       e.preventDefault();
       postAndFollow("/api/auth/sign-in/sso",
         { email: $("workEmail").value, callbackURL: "/sso-result", errorCallbackURL: "/sso-result" }, $("ssoErr"));
     };`,
  );
}

export function consentPage(): Response {
  return page(
    "Approve access",
    `<h1>Allow this app to use Stockroom?</h1>
     <p>App: <code id="client"></code></p>
     <p>It will be able to read your company's orders and sales, create orders, and, if you're an admin, change company settings and invite or remove members. It acts as <strong>you</strong>, in the company you pick.</p>
     <p class="muted">Requested scopes: <span id="scopes"></span></p>
     <button id="allow">Allow</button> <button id="deny">Deny</button>
     <p class="error" id="err" role="alert"></p>`,
    `${POST_AND_FOLLOW}
     const q = new URLSearchParams(location.search);
     document.getElementById("client").textContent = q.get("client_id") || "unknown app";
     document.getElementById("scopes").textContent = q.get("scope") || "none";
     const err = document.getElementById("err");
     document.getElementById("allow").onclick = () => postAndFollow("/api/auth/oauth2/consent", { accept: true }, err);
     document.getElementById("deny").onclick = () => postAndFollow("/api/auth/oauth2/consent", { accept: false }, err);`,
  );
}

// Shown after sign-in to a user in more than one company (postLogin in
// src/auth.ts). The token this connection gets will speak for the company
// picked here, for its whole life: to work in another company later, the
// user disconnects and connects again. Also says so if the user has no
// company at all (every sign-up creates one, so that means something broke).
export function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Which company should this app work in?</h1>
     <p class="muted">The app will act in the company you pick, and only there. To use another company later, disconnect the app and connect it again.</p>
     <ul id="list"></ul>
     <p id="none" hidden>Your account isn't a member of any company, so it can't be connected yet. Ask your company's admin to invite you, then try connecting again.</p>
     <p class="error" id="err" role="alert"></p>`,
    `${POST_AND_FOLLOW}
     const $ = (id) => document.getElementById(id);
     (async () => {
       const res = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
       const companies = res.ok ? await res.json().catch(() => []) : [];
       if (!Array.isArray(companies) || companies.length === 0) { $("none").hidden = false; return; }
       for (const company of companies) {
         const button = document.createElement("button");
         button.type = "button";
         button.textContent = company.name;
         button.onclick = async () => {
           $("err").textContent = "";
           // The organization plugin checks that the user is a member.
           const chosen = await fetch("/api/auth/organization/set-active", {
             method: "POST",
             headers: { "content-type": "application/json" },
             credentials: "same-origin",
             body: JSON.stringify({ organizationId: company.id }),
           });
           if (!chosen.ok) { $("err").textContent = "That company couldn't be chosen. Try again."; return; }
           postAndFollow("/api/auth/oauth2/continue", { postLogin: true }, $("err"));
         };
         const item = document.createElement("li");
         item.appendChild(button);
         $("list").appendChild(item);
       }
     })();`,
  );
}

// Where an invitation link from invite_member leads. The person signs in (or
// creates an account) with the INVITED email, then accepts. The organization
// plugin's own accept endpoint does the checks: right email, pending and
// unexpired invitation, and a verified email (src/auth.ts). Its own script,
// not POST_AND_FOLLOW: this page's query string is ?id=..., not a signed
// OAuth query, and must not be sent as one.
export function acceptInvitationPage(): Response {
  return page(
    "Accept invitation",
    `<h1>Join a company on Stockroom</h1>
     <p id="bad" hidden>This invitation link is incomplete. Ask your company's admin to send it again.</p>
     <form id="signin" hidden>
       <p class="muted">Sign in with the email address the invitation was sent to.</p>
       <div id="nameRow" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
       <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password</label><input id="password" type="password" required minlength="10" autocomplete="current-password">
       <button id="submit" type="submit">Sign in</button>
       <p class="muted"><a href="#" id="toggle">No account yet? Create one</a></p>
     </form>
     <div id="accept" hidden>
       <p>Signed in as <strong id="who"></strong>.</p>
       <button id="yes" type="button">Accept invitation</button>
       <p class="muted"><a href="#" id="signout">Not you? Sign out</a></p>
     </div>
     <p class="error" id="err" role="alert"></p>`,
    `const $ = (id) => document.getElementById(id);
     const invitationId = new URLSearchParams(location.search).get("id") || "";
     async function post(path, body) {
       const res = await fetch(path, {
         method: "POST",
         headers: { "content-type": "application/json" },
         credentials: "same-origin",
         body: JSON.stringify(body),
       });
       return { ok: res.ok, data: await res.json().catch(() => ({})) };
     }
     async function show() {
       const res = await fetch("/api/auth/get-session", { credentials: "same-origin" });
       const session = res.ok ? await res.json().catch(() => null) : null;
       const signedIn = Boolean(session && session.user);
       $("signin").hidden = signedIn;
       $("accept").hidden = !signedIn;
       if (signedIn) $("who").textContent = session.user.email;
     }
     // What each refusal from the organization plugin means for this person.
     const REASONS = {
       EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION:
         "Your email address isn't verified yet. Stockroom doesn't send verification emails, so ask Stockroom support to verify it, then try again.",
       YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION:
         "This invitation is for a different email address. Sign out, then sign in with the address it was sent to.",
       INVITATION_NOT_FOUND:
         "This invitation has expired, was already used, or doesn't exist. Ask your company's admin for a new one.",
     };
     let signingUp = false;
     $("toggle").onclick = (e) => {
       e.preventDefault();
       signingUp = !signingUp;
       $("nameRow").hidden = !signingUp;
       $("submit").textContent = signingUp ? "Create account" : "Sign in";
       $("toggle").textContent = signingUp ? "Already have an account? Sign in" : "No account yet? Create one";
     };
     $("signin").onsubmit = async (e) => {
       e.preventDefault();
       $("err").textContent = "";
       const email = $("email").value, password = $("password").value;
       const result = signingUp
         ? await post("/api/auth/sign-up/email", { name: $("name").value.trim() || email, email, password })
         : await post("/api/auth/sign-in/email", { email, password });
       if (!result.ok) { $("err").textContent = result.data.message || "That didn't work. Try again."; return; }
       show();
     };
     $("signout").onclick = async (e) => {
       e.preventDefault();
       await post("/api/auth/sign-out", {});
       show();
     };
     $("yes").onclick = async () => {
       $("err").textContent = "";
       const result = await post("/api/auth/organization/accept-invitation", { invitationId });
       if (!result.ok) {
         $("err").textContent = REASONS[result.data.code] || result.data.message || "The invitation couldn't be accepted. Try again.";
         return;
       }
       document.body.innerHTML =
         "<h1>You've joined</h1><p>To work in this company from Claude or ChatGPT, disconnect Stockroom there and connect it again, then pick this company.</p>";
     };
     if (!invitationId) { $("bad").hidden = false; } else { show(); }`,
  );
}

// Where an SSO sign-in lands when it wasn't part of connecting an app (inside
// a connection, the flow carries on to /select-company or /consent instead).
// Also shows the error the SSO plugin adds to the URL when sign-in fails.
export function ssoResultPage(): Response {
  return page(
    "Single sign-on",
    `<h1 id="title">You're signed in</h1>
     <p id="msg">You can close this tab, or <a href="/sso-setup">set up single sign-on</a> if you're your company's admin.</p>`,
    `const error = new URLSearchParams(location.search).get("error");
     if (error) {
       document.getElementById("title").textContent = "Single sign-on didn't work";
       // textContent, never HTML: the error comes from the URL.
       document.getElementById("msg").textContent =
         error === "account not linked" || error === "account_not_linked"
           ? "An account with this email already exists here, signed in with a password. Sign in with your password instead, and ask Stockroom support if you need the two joined."
           : "The sign-in was refused (" + error + "). Try again, or ask your company's admin.";
     }`,
  );
}

// For a company ADMIN, signed in on this site: link the company's identity
// provider (OIDC). The SSO plugin checks the admin role and that the IdP's
// origin is on this server's vetted list (SSO_IDP_ORIGINS); our hook in
// src/auth.ts requires a company. The client secret goes from this form
// straight to the server; never paste it into a chat.
export function ssoSetupPage(): Response {
  return page(
    "Set up single sign-on",
    `<h1>Set up single sign-on</h1>
     <p id="out" hidden>Sign in first: <a href="/sign-in">sign in</a> with your admin account, then open this page again.</p>
     <form id="f" hidden>
       <p class="muted">Staff who sign in through this identity provider join the company as <strong>members</strong>. Only an admin of the company can do this.</p>
       <label for="company">Company</label><select id="company" required></select>
       <label for="providerId">Short name (letters, numbers, dashes)</label><input id="providerId" required pattern="[a-z0-9-]{3,40}" placeholder="acme-okta">
       <label for="issuer">Issuer URL (from your identity provider)</label><input id="issuer" type="url" required placeholder="https://acme.okta.com">
       <label for="domain">Staff email domain</label><input id="domain" required placeholder="acme.com">
       <label for="clientId">Client ID</label><input id="clientId" required autocomplete="off">
       <label for="clientSecret">Client secret</label><input id="clientSecret" type="password" required autocomplete="off">
       <button type="submit">Link identity provider</button>
       <p class="error" id="err" role="alert"></p>
     </form>
     <div id="done" hidden>
       <h2 style="font-size:1.1rem">Linked</h2>
       <p>In your identity provider, set this app's redirect (callback) URL to:</p>
       <p><code id="redirect"></code></p>
     </div>`,
    `const $ = (id) => document.getElementById(id);
     (async () => {
       const session = await fetch("/api/auth/get-session", { credentials: "same-origin" }).then((r) => r.ok ? r.json() : null).catch(() => null);
       if (!session || !session.user) { $("out").hidden = false; return; }
       const companies = await fetch("/api/auth/organization/list", { credentials: "same-origin" }).then((r) => r.ok ? r.json() : []).catch(() => []);
       for (const company of companies) {
         const option = document.createElement("option");
         option.value = company.id;
         option.textContent = company.name;
         $("company").appendChild(option);
       }
       $("f").hidden = false;
     })();
     $("f").onsubmit = async (e) => {
       e.preventDefault();
       $("err").textContent = "";
       const res = await fetch("/api/auth/sso/register", {
         method: "POST",
         headers: { "content-type": "application/json" },
         credentials: "same-origin",
         body: JSON.stringify({
           organizationId: $("company").value,
           providerId: $("providerId").value.trim(),
           issuer: $("issuer").value.trim(),
           domain: $("domain").value.trim().toLowerCase(),
           oidcConfig: { clientId: $("clientId").value.trim(), clientSecret: $("clientSecret").value },
         }),
       });
       const data = await res.json().catch(() => ({}));
       $("clientSecret").value = "";
       if (!res.ok) { $("err").textContent = data.message || "The identity provider couldn't be linked."; return; }
       $("f").hidden = true;
       $("redirect").textContent = data.redirectURI || "";
       $("done").hidden = false;
     };`,
  );
}
