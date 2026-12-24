#!/bin/sh
set -eu

Xms="${LANGTOOL_XMS:-512m}"
Xmx="${LANGTOOL_XMX:-4g}"

exec java \
  "-Xms${Xms}" \
  "-Xmx${Xmx}" \
  -cp languagetool-server.jar \
  org.languagetool.server.HTTPServer \
  --port 8010 \
  --public
