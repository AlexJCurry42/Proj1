// Map of the universe: relief and airless-body light, as a GLSL chunk (the
// twin of js/universe/relief.js, which documents and tests every formula; the
// constants come from there, so the two cannot drift). Not wired into any
// program yet: the tiled-globe fragment shader includes it in one line,
//
//     `${FRAGMENT_HEAD}...${RELIEF_CHUNK}...` and then, per fragment:
//
//     vec3 aux  = texture(uAux, vec3(stAux, aLayer)).rgb;       // see INPUTS
//     vec3 nts  = reliefNormalTS(aux);                          // tangent space
//     vec3 nB   = reliefToBody(dB, uFaceRight, nts);            // body frame
//     float L   = reliefLunarLight(nB, dB, sunB, eyeB);         // brightness factor
//     colour    = albedo * L * sunIrradiance;                   // linear light
//
// INPUTS (all in the BODY frame, unit length, float):
//   aux        the aux texel, rgb in 0..1, sampled with LINEAR filtering from a
//              texture uploaded WITHOUT colour conversion (RGB8, not SRGB8;
//              createImageBitmap(blob, {colorSpaceConversion: 'none',
//              premultiplyAlpha: 'none'})). Window: bodytiles.js tileUvWindow,
//              with the aux channel's own level (an aux level may be coarser
//              than the colour's: use the nearest ancestor that has aux).
//   dB         the point's direction from the body's centre (the sphere normal,
//              the same d the colour texel was found from).
//   uFaceRight the right axis r of the patch's cube face (bodytiles.js faceAxes(face).r),
//              a uniform per patch.
//   sunB, eyeB from the point toward the Sun and toward the eye. For light in
//              world axes instead, turn nB and dB by the body's rotation (uBodyRot)
//              and pass world vectors: the light is frame-free.
//   uAuxHeight (optional) vec2(scale_m, offset_m) from index.json channels.aux.height,
//              for reliefHeightM (metres above reference_radius_m); not needed for light.
// OUTPUT: reliefLunarLight is a dimensionless factor, 1 for flat ground with Sun
//   and eye overhead; it multiplies the albedo (colour texel in linear light).
//   ILLUSTRATIVE photometric model (Lommel-Seeliger; LUNAR_PHOTOMETRY in
//   relief.js): a display choice, to be flagged on the body's card as such.
//   No cast shadows; relief is true scale (DISPLAY_EXAGGERATION 1).

import { AUX_NORMAL_ZERO, AUX_NORMAL_UNIT, LUNAR_PHOTOMETRY, DISPLAY_EXAGGERATION } from '../relief.js';

/** @param {number} x */
const float = (x) => (Number.isInteger(x) ? `${x}.0` : String(x));

export const RELIEF_CHUNK = `
const float RELIEF_NORMAL_ZERO = ${float(AUX_NORMAL_ZERO)};
const float RELIEF_NORMAL_UNIT = ${float(AUX_NORMAL_UNIT)};
const float RELIEF_EXAGGERATION = ${float(DISPLAY_EXAGGERATION)};   // display setting; 1 = true relief
const float RELIEF_TERMINATOR_SOFTNESS = ${float(LUNAR_PHOTOMETRY.terminatorSoftness)};   // illustrative
const float RELIEF_MIN_MU = ${float(LUNAR_PHOTOMETRY.minMu)};                              // illustrative

// Tangent-space unit normal of an aux texel (rgb in 0..1).
vec3 reliefNormalTS(vec3 aux) {
  vec2 xy = (aux.rg * 255.0 - RELIEF_NORMAL_ZERO) / RELIEF_NORMAL_UNIT;
  vec3 n = vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
  n.xy *= RELIEF_EXAGGERATION;
  return normalize(n);
}

// Height in metres above the reference sphere: scaleOffset = vec2(scale_m, offset_m).
float reliefHeightM(float auxB, vec2 scaleOffset) {
  return scaleOffset.y + scaleOffset.x * (auxB * 255.0);   // filtered B interpolates between steps
}

// A tangent-space normal turned to the body frame at direction d on the face whose right axis is faceRight.
vec3 reliefToBody(vec3 d, vec3 faceRight, vec3 nts) {
  vec3 t = normalize(faceRight - dot(faceRight, d) * d);
  vec3 b = cross(d, t);
  return normalize(nts.x * t + nts.y * b + nts.z * d);
}

// Lommel-Seeliger, 2 mu0 / (mu0 + mu); 0 where the Sun or the eye is below the local horizon.
float reliefLommelSeeliger(float mu0, float mu) {
  return (mu0 > 0.0 && mu > 0.0) ? 2.0 * mu0 / (mu0 + mu) : 0.0;
}

// Illustrative airless-body light with the relief normal n; d the sphere normal; toward the Sun and the eye.
float reliefLunarLight(vec3 n, vec3 d, vec3 toSun, vec3 toEye) {
  float mu0 = dot(n, toSun);
  float mu = max(dot(n, toEye), RELIEF_MIN_MU);
  float s = dot(d, toSun);
  return reliefLommelSeeliger(mu0, mu) * smoothstep(-RELIEF_TERMINATOR_SOFTNESS, RELIEF_TERMINATOR_SOFTNESS, s);
}
`;
