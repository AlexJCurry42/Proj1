# Assignment: the Milky Way and Andromeda star data (decisions 23, 38, 42, 43)

Read /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/COMMON.md first, with two corrections to it:
- Step 1 base branch is `galaxy-base` (the development head), not v119-demo-base: `git merge --ff-only galaxy-base`.
- The live site is now v123; the development branch `claude/universe-map-v119` is ahead of it.

## What the owner decided
- The detailed models of the Milky Way and of Andromeda are back (decisions 38, 42, 43 in docs/universe/DECISIONS.md).
- About ONE MILLION real stars in total across the two galaxies, the best measured and brightest. Everything else is simulated and labelled as simulated. The pipeline must make it possible to add more real stars later without changing the format.
- For Andromeda, depth along the line of sight is marked as modelled.

## What you build
The data builder for four layers, to the contract in docs/universe/JOURNEY.md, section "Contract for the galaxy-model builder": `milkyway_stars`, `milkyway_sim`, `andromeda_stars`, `andromeda_sim`. Another engineer (the journey engineer) is writing the drawing layer against that same contract right now; they cannot start drawing real data until yours exists. Order your work so they are unblocked early:

1. **Contract and fixture first.** Record the four layers in tools/universe/contract.py and docs/universe/FORMATS.md (attribute blocks, scales, header fields `depth`, `depth_model`, `band`, `colour_system`, HEALPix order, the new cls source code for the Andromeda survey). Add a small, deterministic fixture of each layer to the test fixture the browser suite uses (a few thousand points each; the fixture is synthetic and says so), with the fixture meta.json entries. Commit and push that on its own, and put the exact header and meta.json shapes at the top of your running note, so the drawing layer can be built against it today. If you must change the contract from what JOURNEY.md says, keep the change small, write it in FORMATS.md, and name it in your note and report; do not edit JOURNEY.md (it belongs to the journey engineer).
2. **milkyway_stars (real).** Gaia DR3 beyond the 100 pc of stars_near, leaving out the stars of stars_bright (rule H7). Choose stars whose distances are trustworthy (state the parallax-quality cut or the distance catalogue you use, with its source) and prefer the brightest; say in the header what was selected and why. Look at how tools/universe/builders/stars.py and the `nearby` folder already query Gaia and reuse that access path and its caching.
3. **andromeda_stars (real).** Pick the survey after checking what is actually reachable from GitHub's runners and what its licence allows (candidates: the Hubble PHAT catalogue via MAST or VizieR, PAndAS, Gaia DR3's M31 members). Sky position measured; distance along the line of sight placed on an inclined-disc model with published inclination and position angle (cite them), carried per star as `depth_pc`, and flagged as modelled in the header and in meta.json's accuracy line.
4. **milkyway_sim and andromeda_sim (simulated).** A defensible, cited structural model (thin and thick disc, bulge or bar, halo, spiral arms where the literature supports them), drawn deterministically from a seed. milkyway_sim exists only where the real stars are incomplete; state the completeness rule. Every point carries cls source 15 and the header says simulated. Never describe a simulated point as measured.
5. **Tiers and regions** as the contract says: tier 0 a light overview (about 50,000 points across the four layers) that loads with the map; further tiers by brightness, split into HEALPix regions.
6. **Validation**: additions to tools/universe/validate.py that would catch a wrong frame or scale (for example: the Galactic centre direction and distance, the disc's flattening, M31's centre, distance and position angle on the sky, real and simulated never mixed, counts within the stated budget).
7. **Wire it into the build**: the builder runs under `universe-dev.yml` (single builder, artifact) and is a known script for `universe-build.yml`. Run it for real on GitHub's runners and read the log to the end. Do NOT run a publishing build (`publish` input) yourself: give me the run id of a clean artifact run and I publish after review.

## Size budget
The four layers together: at most about 40 MB on disk, tier 0 of all four together at most about 1 MB. If the budget and "one million real stars" conflict, the million real stars win and the simulated layers shrink; tell me the numbers.

## Yours to edit
tools/universe/builders/ (new files for this builder, its requirements file, its tests), tools/universe/contract.py, tools/universe/validate.py, docs/universe/FORMATS.md, tools/universe/README.md, the universe test fixture and its generator, the script lists in .github/workflows/universe-dev.yml and universe-build.yml. Nothing under js/ (the journey engineer owns js/universe; a second engineer owns navigation). If the engine needs something from you or you from it, write it in your note and report it.

## Running note
/tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/run/galaxy.md

## Leads (not proof)
- /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/run/foundation.md and scales.md: how the earlier builders reached Gaia and other hosts from runners, what refused, how reuse of earlier runs works.
- docs/universe/DATA-DESIGN.md has the original (pre-deferral) design for a milkyway_model layer; decision 24 dropped the old fixture's milkyway_model.upc.
- A server that refuses is respected. If a source is unreachable from runners, say so and take the next candidate; do not retry in a loop.
