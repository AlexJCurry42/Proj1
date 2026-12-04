// Defects D2 and D3: what does the SIMBAD tap path say for a given parallax?
// PLX=-2.5 PLX_ERR=0.8 node plx.mjs <repo root>   (fetch is replaced: no network)
// Before the fix -2.5 mas gave "-400.0 pc (from parallax)"; the unit suite
// now covers the cases (tests/unit.mjs, "parallax: ...").
const root = process.argv[2];
const answers = [Number(process.env.PLX)];
let i = 0;
globalThis.fetch = async (url) => {
  const u = decodeURIComponent(String(url));
  const k = [0, 1, 2].find((n) => u.includes(`'ICRS', ${10 + n}, 20`) || u.includes(`'ICRS',${10 + n},20`));
  const plx = Number(process.env.PLX); i++;
  const err = process.env.PLX_ERR == null ? null : Number(process.env.PLX_ERR);
  const body = JSON.stringify({ metadata: ['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'plx_err', 'sp_type', 'dist'].map((name) => ({ name })), data: [[1, `TEST plx=${plx}`, '*', 10, 20, plx, err, 'G2V', 0]] });
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
};
const { fetchSimbadNear } = await import(`${root}/js/simbad.js`);
for (let k = 0; k < answers.length; k++) {
  const rec = await fetchSimbadNear(10 + k, 20, 1 / 3600);
  console.log(`plx_value=${answers[k]} mas, plx_err=${process.env.PLX_ERR ?? 'none'} -> detail panel Distance row: ${JSON.stringify(rec.distance.text)}`);
}
