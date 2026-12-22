#!/usr/bin/env bash
# Safe .env loading, shared by every script in this directory.
#
# `set -a; source .env; set +a` is the common shortcut and it is wrong here for
# two reasons:
#
#   1. Bash expands values. A Supabase password containing `$Foo` becomes an
#      attempted variable lookup, which under `set -u` aborts the script with
#      "unbound variable" — and without `set -u` silently truncates the password.
#   2. Bash EXECUTES values. A `$(...)` or backtick anywhere in the file runs as
#      a command. A .env is a credentials file, not a shell script.
#
# This parser splits on the first `=`, strips optional surrounding quotes, and
# assigns with `printf -v`, which performs no expansion and no execution.

# load_env <file>
load_env() {
  local file="$1" line key value
  [[ -f "$file" ]] || { echo "No $file found. Run: cp .env.example .env" >&2; return 1; }

  while IFS= read -r line || [[ -n "$line" ]]; do
    # Trim leading whitespace.
    line="${line#"${line%%[![:space:]]*}"}"
    # Skip blanks and comments.
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" != *=* ]] && continue

    key="${line%%=*}"
    value="${line#*=}"

    key="${key#export }"
    # Trim trailing whitespace from the key.
    key="${key%"${key##*[![:space:]]}"}"

    # Ignore anything that isn't a valid shell identifier.
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue

    # Strip one layer of matching surrounding quotes.
    if [[ ${#value} -ge 2 && "$value" == \"*\" ]]; then
      value="${value:1:${#value}-2}"
    elif [[ ${#value} -ge 2 && "$value" == \'*\' ]]; then
      value="${value:1:${#value}-2}"
    fi

    # printf -v assigns literally: no expansion, no subshell.
    printf -v "$key" '%s' "$value"
    export "${key?}"
  done < "$file"
}

# dotenv_quote <value>
#
# Emits a value safe to write into a .env-style file consumed by Next.js or
# wrangler. Single quotes are used where possible because dotenv parsers treat
# single-quoted values as literal — which is what keeps a `$` in a password
# intact on the way back out.
dotenv_quote() {
  local value="$1"
  if [[ "$value" != *"'"* ]]; then
    printf "'%s'" "$value"
  else
    # Contains a single quote, so fall back to double quotes and escape the
    # characters a dotenv parser would otherwise interpret.
    local escaped="${value//\\/\\\\}"
    escaped="${escaped//\"/\\\"}"
    escaped="${escaped//\$/\\\$}"
    printf '"%s"' "$escaped"
  fi
}

# require_var <NAME> — warn (don't fail) when a value is missing.
require_var() {
  if [[ -z "${!1:-}" ]]; then
    echo "  WARN  $1 is empty in .env" >&2
    return 1
  fi
  return 0
}
