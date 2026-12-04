#!/bin/bash
# usage: dispatch.sh <script path under tools/universe> [args] [keep true|false]
printf '%s' "{\"ref\":\"claude/universe-map-v119\",\"inputs\":{\"script\":\"$1\",\"args\":\"$2\",\"keep_output\":\"${3:-false}\"}}" | gh api -X POST repos/AlexJCurry42/Proj1/actions/workflows/universe-dev.yml/dispatches --input - && echo "dispatched $1 $2"
sleep 8
gh api "repos/AlexJCurry42/Proj1/actions/workflows/universe-dev.yml/runs?per_page=3" --jq '.workflow_runs[] | "\(.id) \(.status) \(.conclusion) \(.head_sha[0:7]) \(.display_title)"'
