#!/usr/bin/env bash
# The architecture check (step 17): fails any change that crosses a boundary
# in ARCHITECTURE.md, naming the rule, the file and the line. CI runs it on
# every push; run it yourself with `npm run check:architecture`.
#
# What it CAN'T catch (it is a text search, not a type checker):
#   - code that builds the forbidden text at run time, for example
#     "set_" + "config", or SQL read from a file;
#   - a rule broken in a file type it doesn't search (only .ts files under
#     src/, scripts/ and test/; SQL migrations are not searched);
#   - a re-export: a file that imports src/tenant.ts legally and hands its
#     functions on to another module;
#   - lines it treats as comments (starting with // or *), so code hidden
#     after a comment marker on the same line as real code is still seen,
#     but a statement that starts with * is skipped.
#   - B2: a getByName call split over two lines; B3: a key held in a
#     variable that was not built by tenantKey;
#   - C: a secret read by destructuring (const { X } = env) or env[name];
#   - E: a tool schema defined outside src/index.ts, or a field name that
#     means a company or user but is spelled some other way.
# A passing check is evidence, not proof: the review still matters.
#
# It fails (exit 1) if any rule is broken, and also if a folder it searches
# is missing or a search itself fails (exit 2), so it can never pass by
# searching nothing.
set -euo pipefail

cd "$(dirname "$0")/.."

FOLDERS=(src scripts test)
for f in "${FOLDERS[@]}" src/tenant.ts src/db.ts; do
  if [[ ! -e "$f" ]]; then
    echo "check-architecture: $f is missing, so the check can't run." >&2
    exit 2
  fi
done

broken=0
report() { # rule file:line text
  echo "BROKEN $1: $2"
  echo "    $3"
  broken=1
}

# grep, but a real error (exit 2) stops the check; "no match" (exit 1) is fine.
search() {
  local out status
  set +e
  out=$(grep -rnE --include='*.ts' "$@")
  status=$?
  set -e
  if [[ $status -gt 1 ]]; then
    echo "check-architecture: a search failed (grep $*)." >&2
    exit 2
  fi
  printf '%s' "$out"
}

# Drop comment lines: what follows "file:line:" starts with // or *.
code_only() { grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*)' || true; }

# --- A1: only src/tenant.ts calls set_config --------------------------------
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  file=${hit%%:*}
  [[ "$file" == "src/tenant.ts" ]] && continue
  report A1 "${hit%%:*}:$(cut -d: -f2 <<<"$hit")" "set_config outside src/tenant.ts"
done < <(search -i 'set_config' "${FOLDERS[@]}" | code_only)

# --- A2: SET LOCAL only in src/tenant.ts, or a named setting in a named file
allowed_set_local() { # file setting
  case "$1:$2" in
    src/policy-search.ts:hnsw.iterative_scan) return 0 ;;
    scripts/explain-search.ts:ROLE | scripts/explain-search.ts:enable_seqscan) return 0 ;;
    scripts/index-benchmark.ts:enable_indexscan | scripts/index-benchmark.ts:enable_sort | \
      scripts/index-benchmark.ts:enable_seqscan | scripts/index-benchmark.ts:enable_bitmapscan | \
      scripts/index-benchmark.ts:hnsw.iterative_scan) return 0 ;;
    test/node/row-level-security.test.ts:ROLE) return 0 ;;
  esac
  return 1
}
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  file=${hit%%:*}
  line=$(cut -d: -f2 <<<"$hit")
  [[ "$file" == "src/tenant.ts" ]] && continue
  # Every SET LOCAL on the line must name an allowed setting.
  while IFS= read -r setting; do
    [[ -z "$setting" ]] && continue
    if [[ "${setting^^}" == "ROLE" ]]; then setting=ROLE; fi
    allowed_set_local "$file" "$setting" || report A2 "$file:$line" "SET LOCAL $setting is not on the allowed list for this file"
  done < <(grep -oiE 'SET LOCAL [A-Za-z_.]+' <<<"${hit#*:*:}" | awk '{print $3}')
done < <(search -i 'SET LOCAL' "${FOLDERS[@]}" | code_only)

# --- A3: who may import src/tenant.ts ---------------------------------------
TENANT_IMPORTERS=(
  src/db.ts
  scripts/seed.ts
  scripts/policy-loader.ts
  scripts/eval-retrieval.ts
  scripts/explain-search.ts
  scripts/index-benchmark.ts
  scripts/compare-product-search.ts
  scripts/tenant-registry.ts
)
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  file=${hit%%:*}
  [[ "$file" == src/tenant.ts || "$file" == test/* ]] && continue
  ok=0
  for allowed in "${TENANT_IMPORTERS[@]}"; do [[ "$file" == "$allowed" ]] && ok=1; done
  [[ $ok -eq 1 ]] || report A3 "$file:$(cut -d: -f2 <<<"$hit")" "imports src/tenant.ts; tools go through forTenant in src/db.ts"
done < <(search "(from|import\\() *[\"'][^\"']*/tenant(\\.ts)?[\"']" "${FOLDERS[@]}" | code_only)

# --- A4: in src/, only src/tenant.ts opens or ends a transaction -------------
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  file=${hit%%:*}
  [[ "$file" == "src/tenant.ts" ]] && continue
  report A4 "$file:$(cut -d: -f2 <<<"$hit")" "opens or ends a transaction outside src/tenant.ts"
done < <(search -i "[\"'\`][[:space:]]*(BEGIN|START TRANSACTION|COMMIT|ROLLBACK)([[:space:]]*[\"'\`;]|[[:space:]]+(READ|ISOLATION|WORK|TRANSACTION))" src | code_only)

# ===== Rules B to E (decided 21 December 2026; see ARCHITECTURE.md) =======
for f in widgets src/tenant-context.ts src/index.ts; do
  [[ -e "$f" ]] || { echo "check-architecture: $f is missing, so the check can't run." >&2; exit 2; }
done
at() { echo "${1%%:*}:$(cut -d: -f2 <<<"$1")"; }

# --- B1: tenant names ("org:...") are built only in src/tenant-context.ts ----
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  [[ "${hit%%:*}" == "src/tenant-context.ts" ]] && continue
  report B1 "$(at "$hit")" "builds an org:... name by hand; use tenantKey or tenantObjectName (src/tenant-context.ts)"
done < <(search "[\`\"']org:" src | code_only)

# --- B2: a Durable Object is reached only by a name from the tenant helpers --
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  grep -qE "(getByName|idFromName)\((tenantKey|tenantObjectName)\(" <<<"$hit" && continue
  report B2 "$(at "$hit")" "Durable Object name not built by tenantKey or tenantObjectName on this line"
done < <(search "\.(getByName|idFromName|idFromString)\(" src | code_only)

# --- B3: no KV key written as a literal -------------------------------------
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  report B3 "$(at "$hit")" "KV key given as a literal; build it with tenantKey"
done < <(search "env\.SETTINGS_CACHE\.(get|put|delete|getWithMetadata)\([[:space:]]*[\`\"']" src | code_only)

# --- C: secrets are read from env only in their named modules ---------------
secret_reader() { # secret file
  case "$1:$2" in
    BETTER_AUTH_SECRET:src/auth.ts) return 0 ;;
    CURSOR_SECRET:src/cursor.ts) return 0 ;;
    REQUEST_STATE_KEY:src/confirm.ts) return 0 ;;
  esac
  return 1
}
for secret in BETTER_AUTH_SECRET CURSOR_SECRET REQUEST_STATE_KEY; do
  while IFS= read -r hit; do
    [[ -z "$hit" ]] && continue
    secret_reader "$secret" "${hit%%:*}" || report C "$(at "$hit")" "reads $secret; only its named module may"
  done < <(search "\b$secret\b" src widgets | code_only)
done

# --- D: the database driver -------------------------------------------------
# D1: only src/db.ts imports pg as a value (opens connections). Other src/
#     modules may import its TYPES, to accept the client forTenant hands them.
# D2: the files that face the model (tools, resources, widgets) never import
#     pg at all, not even its types.
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  file=${hit%%:*}
  case "$file" in
    src/index.ts | src/widgets.ts | src/skills.ts | widgets/*) report D2 "$(at "$hit")" "the model-facing code imports the database driver pg" ;;
    src/db.ts) ;;
    *) grep -qE "import type " <<<"$hit" || report D1 "$(at "$hit")" "imports pg as a value; only src/db.ts opens connections" ;;
  esac
done < <(search "(from|import\() *[\"']pg[\"']|require\([\"']pg[\"']" src widgets | code_only)

# --- E: no tool input field names a company or a user -----------------------
while IFS= read -r hit; do
  [[ -z "$hit" ]] && continue
  report E "$(at "$hit")" "a field that names a company or user in a tool's file; the tenant comes only from the token"
done < <(search -i "\b(org_?id|user_?id|company_?id|tenant_?id|organi[sz]ation_?id|member_?id)[\"']?[[:space:]]*:[[:space:]]*z\." src/index.ts | code_only)

if [[ $broken -eq 1 ]]; then
  echo "check-architecture: FAILED. See ARCHITECTURE.md for the rules."
  exit 1
fi
echo "check-architecture: OK (rules A1 to A4, B1 to B3, C, D1, D2 and E)."
