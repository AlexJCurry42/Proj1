cd /home/user/Proj1
gh api -X POST repos/AlexJCurry42/Proj1/actions/workflows/universe-dev.yml/dispatches -f ref=claude/universe-map-v119 -f 'inputs[script]=tools/universe/builders/bodyclouds.py' -f 'inputs[args]=--trial --width 4096' || exit 1
sleep 25
RID=$(gh api "repos/AlexJCurry42/Proj1/actions/workflows/universe-dev.yml/runs?per_page=1" --jq '.workflow_runs[0].id')
while :; do S=$(gh api repos/AlexJCurry42/Proj1/actions/runs/$RID --jq '.status+" "+(.conclusion//"")'); case "$S" in completed*) break;; esac; sleep 45; done
J=$(gh api repos/AlexJCurry42/Proj1/actions/runs/$RID/jobs --jq '.jobs[0].id')
gh api repos/AlexJCurry42/Proj1/actions/jobs/$J/logs > $SCRATCH/clouds-trial5.log
echo "run $RID $S"; wc -c $SCRATCH/clouds-trial5.log
