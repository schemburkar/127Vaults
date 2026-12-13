#!/bin/sh
set -eu
bundle=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
supported_node() {
  [ -x "$1" ] && "$1" -e 'process.exit(process.versions.node.split(".")[0] === "24" ? 0 : 1)'
}
if [ -n "${VAULTS_NODE:-}" ]; then
  case "$VAULTS_NODE" in
    /*/node) if supported_node "$VAULTS_NODE"; then exec "$VAULTS_NODE" "$bundle/install.mjs" "$@"; fi ;;
    *) echo 'VAULTS_NODE must point to an absolute node path.' >&2; exit 1 ;;
  esac
else
  case "$bundle" in
    */server-????????-????-????-????-????????????/app/*)
      private_node="$bundle/../../../runtime/node"
      if supported_node "$private_node"; then exec "$private_node" "$bundle/install.mjs" "$@"; fi ;;
  esac
  node_path=$(command -v node || true)
  if [ -n "$node_path" ] && supported_node "$node_path"; then exec "$node_path" "$bundle/install.mjs" "$@"; fi
fi
echo 'Node.js 24 is unavailable. Use the runtime installed by 127Vaults, set VAULTS_NODE to its full path, or install Node.js 24 for a manual bundle.' >&2
exit 1
