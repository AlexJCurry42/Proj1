// Map of the universe: the label contract. Layers PRODUCE label records;
// the interface stream PLACES them (rules in ENGINE-DESIGN.md 6.2) and
// builds cards from them. This file fixes the record, the vocabulary and
// the placement signature, so both sides can be written apart. Placement
// itself is not here yet.
//
// The status vocabulary is the map's honesty: it is how a viewer tells a
// measured thing from a debated one, a diagram or a simulation. A record
// without a valid status cannot be made.

/** What a label is attached to. */
export const LABEL_KINDS = Object.freeze(['home', 'planet', 'moon', 'star', 'galaxy', 'cluster', 'structure',
  'landmark', 'ring', 'edge', 'simulated-region']);

/**
 * How sure the thing is, and how its label and card say so
 * (ENGINE-DESIGN 6.3; the first four come from the data, DATA-DESIGN 7.3;
 * `schematic` and `simulated` are drawing kinds the engine owns).
 * `suffix` is appended to the label's name; `card` is the card's status
 * line (empty: nothing needs saying).
 */
export const LABEL_STATUS = Object.freeze({
  established: Object.freeze({ suffix: '', card: '' }),
  debated: Object.freeze({ suffix: '', card: 'Real data; its interpretation is disputed.' }),
  'single-study': Object.freeze({ suffix: ' · one study', card: 'Reported in one study, not yet confirmed.' }),
  'model-derived': Object.freeze({ suffix: '', card: 'Inferred from galaxy motions; its boundary depends on the model.' }),
  schematic: Object.freeze({ suffix: ' · schematic', card: 'Drawn from theory and measurements; nobody has seen it from outside.' }),
  simulated: Object.freeze({
    suffix: '',
    card: 'Simulated: what the standard cosmological model predicts where no survey has looked. Not real galaxies.'
  })
});

/**
 * One thing that can be labelled and tapped.
 *
 * @typedef {Object} LabelRecord
 * @property {string} id          unique and stable across frames ("planet:saturn", "lvdb:andromeda_1")
 * @property {string} name        the text shown, without any status suffix
 * @property {readonly number[]} worldPos  float64 metres, world frame
 * @property {number} rank        0 is the most important; lower ranks win a collision
 * @property {string} kind        one of LABEL_KINDS
 * @property {keyof typeof LABEL_STATUS} status
 * @property {number} extentM     the thing's physical size or distance scale, metres: its label shows while this is 14 px to 6,000 px on screen
 * @property {readonly number[]} [parentPos]  world position of the thing it collapses into (rule H3)
 * @property {number} [minLogD]   camera distances (log10 m) outside which the label is not offered
 * @property {number} [maxLogD]
 * @property {Object} [card]      what a tap shows; the interface stream defines its fields
 */

/** @param {unknown} p @returns {p is number[]} */
const isPoint = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

/**
 * Check and freeze a label record. Layers build every record through this,
 * so a misspelt kind or status fails where it is written, not as a missing
 * label on a phone.
 * @param {LabelRecord} record
 * @returns {Readonly<LabelRecord>}
 */
export function labelRecord(record) {
  const { id, name, worldPos, rank, kind, status, extentM, parentPos, minLogD, maxLogD } = record;
  /** @param {string} what @returns {never} */
  const fail = (what) => { throw new TypeError(`label ${JSON.stringify(id)}: ${what}`); };
  if (typeof id !== 'string' || !id) fail('id must be a non-empty string');
  if (typeof name !== 'string' || !name) fail('name must be a non-empty string');
  if (!isPoint(worldPos)) fail('worldPos must be three finite numbers (metres)');
  if (!Number.isFinite(rank) || rank < 0) fail('rank must be a number, 0 or more');
  if (!LABEL_KINDS.includes(kind)) fail(`unknown kind "${kind}"`);
  if (!Object.hasOwn(LABEL_STATUS, status)) fail(`unknown status "${status}"`);
  if (!(extentM > 0)) fail('extentM must be a positive length in metres');
  if (parentPos !== undefined && !isPoint(parentPos)) fail('parentPos must be three finite numbers');
  for (const [key, v] of [['minLogD', minLogD], ['maxLogD', maxLogD]]) {
    if (v !== undefined && !Number.isFinite(v)) fail(`${key} must be a number`);
  }
  return Object.freeze({ ...record, worldPos: Object.freeze([...worldPos]), parentPos: parentPos && Object.freeze([...parentPos]) });
}

/**
 * The text a label shows: its name plus what its status adds ("Oort cloud · schematic").
 * @param {Readonly<LabelRecord>} record
 */
export function labelText(record) {
  return record.name + LABEL_STATUS[record.status].suffix;
}

/**
 * A label that placement decided to show this frame.
 *
 * @typedef {Object} PlacedLabel
 * @property {Readonly<LabelRecord>} record
 * @property {number} x        anchor in CSS pixels (the thing's projected position)
 * @property {number} y
 * @property {'right'|'left'} side  which side of the anchor the text sits
 * @property {number} alpha    target opacity 0..1 (the caller eases toward it over 160 ms)
 */

/**
 * Placement: which of the records are shown this frame, and where. The
 * interface stream implements this in this file, following ENGINE-DESIGN
 * 6.2 (on screen, extent window, parent separation, relevance, greedy by
 * rank, the per-device cap). It must be a pure function of its arguments
 * so the label test can assert no two rectangles overlap.
 *
 * @callback PlaceLabels
 * @param {import('../types/map-engine.js').FrameState} fs
 * @param {Readonly<LabelRecord>[]} records  every layer's records for this frame (LayerRegistry.labels)
 * @param {{maxLabels:number}} options       maxLabels from the device tier (tiers.js)
 * @returns {PlacedLabel[]}
 */
