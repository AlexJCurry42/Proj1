#!/usr/bin/env bash
# Project Planetarium — called by .github/workflows/data-refresh.yml when one
# dataset's refresh step fails: put that dataset's files back to their last
# committed version (a failed step may have half-written them), warn, and
# record the failure so the run still commits every OTHER dataset.
#
#   bash tools/keep-previous-snapshot.sh <dataset> <file>...
set -euo pipefail
name="$1"; shift
git checkout HEAD -- "$@"
echo "::warning title=Data refresh: ${name} kept its previous snapshot::The ${name} refresh failed this run (see the step above); kept the committed $*"
echo "$name" >> "${RUNNER_TEMP:-/tmp}/failed-datasets"
