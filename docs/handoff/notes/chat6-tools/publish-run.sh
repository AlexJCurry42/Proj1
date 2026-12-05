cd /home/user/Proj1
gh api -X POST repos/AlexJCurry42/Proj1/actions/workflows/universe-build.yml/dispatches -f ref=claude/universe-map-v119 -f 'inputs[scripts]=tools/universe/builders/bodytiles.py --body earth --earthx --clouds' -f 'inputs[publish]=true' || exit 1
sleep 25
RID=$(gh api "repos/AlexJCurry42/Proj1/actions/workflows/universe-build.yml/runs?per_page=1" --jq '.workflow_runs[0].id')
while :; do S=$(gh api repos/AlexJCurry42/Proj1/actions/runs/$RID --jq '.status+" "+(.conclusion//"")'); case "$S" in completed*) break;; esac; sleep 60; done
: > $SCRATCH/clouds-build5.log
for J in $(gh api repos/AlexJCurry42/Proj1/actions/runs/$RID/jobs --jq '.jobs[].id'); do gh api repos/AlexJCurry42/Proj1/actions/jobs/$J/logs >> $SCRATCH/clouds-build5.log 2>/dev/null; done
echo "run $RID $S"; gh api repos/AlexJCurry42/Proj1/actions/runs/$RID/jobs --jq '.jobs[]|.name+" "+(.conclusion//"")'
grep -i -E "clouds.*bytes|smooth|Universe build|total|MAX_BUILD|over the cap" $SCRATCH/clouds-build5.log | sed 's/^[0-9T:.Z-]* //' | cut -c1-240 | tail -15
