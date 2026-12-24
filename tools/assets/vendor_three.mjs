// Copies the three.js r160 addons that the 3D view uses into distra/web/js/vendor/three, following their relative
// imports, and rewrites `from "three"` to a shim that re-exports the global THREE of three.min.js.
//   node vendor_three.mjs node_modules/three/examples/jsm ../../distra/web/js/vendor/three
import fs from 'node:fs'; import path from 'node:path';
const [,, srcRoot, outRoot] = process.argv;
const entries = [
  'loaders/GLTFLoader.js','loaders/RGBELoader.js','libs/meshopt_decoder.module.js',
  'postprocessing/EffectComposer.js','postprocessing/RenderPass.js','postprocessing/UnrealBloomPass.js','postprocessing/OutputPass.js'];
const seen = new Set(), names = new Set();
const re = /import\s*(?:\{([^}]*)\}|(\*\s*as\s+\w+)|(\w+))\s*from\s*['"]([^'"]+)['"]/g;
function visit(rel){
  if(seen.has(rel)) return; seen.add(rel);
  let code = fs.readFileSync(path.join(srcRoot, rel),'utf8');
  for(const m of code.matchAll(re)){
    const spec = m[4];
    if(spec==='three'){ if(m[2]) throw new Error('namespace import in '+rel); m[1].split(',').map(s=>s.trim()).filter(Boolean).forEach(s=>names.add(s.split(/\s+as\s+/)[0].trim())); }
    else if(spec.startsWith('.')) visit(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
    else throw new Error('bare import '+spec+' in '+rel);
  }
  const up = path.posix.relative(path.posix.dirname(rel), 'three-shim.js');
  code = code.replace(/from\s*['"]three['"]/g, `from '${up.startsWith('.')?up:'./'+up}'`);
  const dst = path.join(outRoot, rel); fs.mkdirSync(path.dirname(dst),{recursive:true}); fs.writeFileSync(dst, code);
}
entries.forEach(visit);
const list=[...names].sort();
fs.writeFileSync(path.join(outRoot,'three-shim.js'),
`// Lets the unmodified three.js r160 addons in this directory use the classic build (three.min.js),
// which defines the global THREE. Import addons only after that script has loaded.
const T = globalThis.THREE;
if (!T) throw new Error("three.min.js must be loaded before the three.js addons");
${list.map(n=>`export const ${n} = T.${n};`).join('\n')}
`);
// The decoder belongs to another project under the same licence, which asks for its own copyright line and the text beside it.
const licence = fs.readFileSync(path.join(srcRoot,'../../LICENSE'),'utf8').trim();
const [holder] = fs.readFileSync(path.join(srcRoot,'libs/meshopt_decoder.module.js'),'utf8').match(/Copyright .*/);
fs.writeFileSync(path.join(outRoot,'LICENSE'), `${licence}\n
--------------------------------------------------------------------------------
libs/meshopt_decoder.module.js is part of meshoptimizer (https://github.com/zeux/meshoptimizer):\n
${licence.replace(/Copyright .*/, holder)}\n`);
console.log([...seen].join('\n')); console.log(list.length,'names');
