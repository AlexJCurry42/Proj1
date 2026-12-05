cd /home/user/Proj1; sleep 40
RID=$(gh api "repos/AlexJCurry42/Proj1/actions/runs?branch=claude/deep-sky-atlas-81s2ak&per_page=5" --jq '[.workflow_runs[]|select(.name=="Checks" and (.head_sha|startswith("79439b0")))][0].id')
echo "checks run $RID"
while :; do S=$(gh api repos/AlexJCurry42/Proj1/actions/runs/$RID --jq '.status+" "+(.conclusion//"")'); case "$S" in completed*) break;; esac; sleep 60; done
echo "live Checks: $S"; gh api "repos/AlexJCurry42/Proj1/actions/runs/$RID/jobs?per_page=40" --jq '.jobs[]|[.name,(.conclusion//"")]|@tsv'
