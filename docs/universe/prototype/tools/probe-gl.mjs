// Lists what the headless (SwiftShader) WebGL2 context offers.
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage();
const r = await p.evaluate(() => {
  const c = document.createElement('canvas'); const gl = c.getContext('webgl2');
  if (!gl) return 'no webgl2';
  return {
    ext: gl.getSupportedExtensions(), maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    r: gl.getParameter(gl.RENDERER), ps: String(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)),
    vsHigh: gl.getShaderPrecisionFormat(gl.VERTEX_SHADER, gl.HIGH_FLOAT).precision,
    fsMed: gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.MEDIUM_FLOAT).precision,
    depthBits: gl.getParameter(gl.DEPTH_BITS)
  };
});
console.log(JSON.stringify(r, null, 1));
await b.close();
