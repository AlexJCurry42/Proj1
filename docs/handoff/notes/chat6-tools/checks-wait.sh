cd /home/user/Proj1; SHA=${1:-$(git rev-parse HEAD)}; sleep 60
while :; do R=$(gh api "repos/AlexJCurry42/Proj1/commits/$SHA/check-runs?per_page=60" --jq '[.check_runs[]|select(.name=="All checks passed")|.status+" "+(.conclusion//"")]|first'); case "$R" in completed*) break;; esac; sleep 90; done
echo "$SHA $R"; gh api "repos/AlexJCurry42/Proj1/commits/$SHA/check-runs?per_page=60" --jq '.check_runs[]|select(.name|test("Browser|Unit|ESLint|Type"))|[.id,.name,.conclusion]|@tsv'
