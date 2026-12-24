// The pages a person sees while connecting Claude or ChatGPT:
//   /sign-in         sign in or create an account (email and password)
//   /select-company  pick the company the connection speaks for,
//                    shown only to someone in more than one company
//   /consent         approve or deny the app's access
// and one they open from a link a manager sends them:
//   /accept-invitation  join a company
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
<title>${title} · Stockroom Inventory</title><style>${STYLE}</style></head>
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
     <p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>`,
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
     };`,
  );
}

export function consentPage(): Response {
  return page(
    "Approve access",
    `<h1>Allow this app to use Stockroom?</h1>
     <p>App: <code id="client"></code></p>
     <p>It will be able to read your company's stock, suppliers and purchase orders, record stock changes and ask for orders, and, if you're a manager, approve orders, change settings and invite or remove people. It acts as <strong>you</strong>, in the company you pick.</p>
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
     <p id="none" hidden>Your account isn't a member of any company, so it can't be connected yet. Ask your company's manager to invite you, then try connecting again.</p>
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
     <p id="bad" hidden>This invitation link is incomplete. Ask your company's manager to send it again.</p>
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
         "This invitation has expired, was already used, or doesn't exist. Ask your company's manager for a new one.",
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
