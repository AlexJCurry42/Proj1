# One interconnected universe: design and build assignment (queued)

The owner's instruction (docs/universe/DECISIONS.md, decision 26) is the specification: continuous travel between Earth's surface, the Solar System, nearby star systems, the Milky Way, the Local Group, the cosmic web and the observable universe, feeling like one universe and not like modes, with scientifically appropriate transitions.

Working assumptions the project manager is proceeding on unless the owner says otherwise:
- Earth's surface IS the sky view. Pulling back from the whole sky lifts off into the map at Earth; diving to Earth in the map lands under the sky, looking the same way. The Sky | Universe switch remains as a shortcut between the two ends.
- The Milky Way and Andromeda detailed models and their million stars stay deferred (decision 24). The journey still needs something at those scales, so it uses minimal stand-ins: the real nearby stars already built (about 48,000, with brightness and colour) and a simple labelled schematic of the Milky Way, both replaceable later without redesign.

Deliver a short design first (one page per transition: what is on screen before, during and after, what fades and why in physical terms such as apparent size, brightness and resolution, which data file feeds it, and what is real, modelled or simulated), then build in this order: Local Group layer; nearby stars; the schematic Milky Way; Solar System (orbits, planets at the app clock, small bodies, spacecraft); Earth and Moon globes from real imagery; the sky lift-off and landing; the scale ladder as the zoom control; "Dive to Earth". Every hand-over uses the engine's shared fade rules (no layer-specific hacks) and the exact-lattice precision path.
