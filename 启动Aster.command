#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
export ASTER_OPEN_BROWSER=1
exec /bin/bash ./asterctl start
