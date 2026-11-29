import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=file=>readFile(path.join(root,file),'utf8');
const assets=['outage-trainer.js','outage-trainer-model.js','outage-trainer-assets/station.js','outage-trainer-assets/station.svg','outage-trainer.css'];
const output=path.resolve(process.argv[2]||path.join(root,'outputs','outage-trainer'));
await mkdir(output,{recursive:true});
// The public worker consumes a path-to-text asset map. Stage all imports under
// the same relative paths used by the standalone Outage Manager entry point.
const files=['outage-manager.html','outage-manager-package.html','outage-manager.css','uwpc-desk.css','outage-manager.js','outage-field-help.js','outage-plan-picker.js','outage-device-picker.js','outage-package-review.js','uwpc-desk.js',...assets];
const workerDir=path.join(output,'worker-assets');
const imports=[],entries=[];
for(const [i,file] of files.entries()){
  const dest=path.join(workerDir,file);
  await mkdir(path.dirname(dest),{recursive:true});
  await writeFile(dest,await read(file));
  imports.push("import a"+i+" from './"+file+"?raw';");
  entries.push("  '"+file+"': a"+i);
}
await writeFile(path.join(workerDir,'assets.ts'),imports.join('\n')+'\nexport default {\n'+entries.join(',\n')+'\n};\n');
// Portable free practice uses the identical ES modules and SVG entirely offline.
const asModule=script=>'data:text/javascript;base64,'+Buffer.from(script).toString('base64');
const ui=(await read(assets[0])).replace("'./outage-trainer-assets/station.js'","'trainer-station'").replace("'./outage-trainer-model.js'","'trainer-engine'");
const map={imports:{'trainer-station':asModule(await read(assets[2])),'trainer-engine':asModule(await read(assets[1])),'trainer-ui':asModule(ui)}};
const css=(await read('outage-manager.css'))+'\n'+await read(assets[4]);
const page='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Trainer · Outage Manager</title><style>'+css+'\n#main{margin:auto}</style><main id="main"></main><template id="drawing">'+await read(assets[3])+'</template><script type="importmap">'+JSON.stringify(map)+'</script><script type="module">import {mount} from "trainer-ui";mount(document.querySelector("main"),document.querySelector("template").innerHTML);</script></html>';
await writeFile(path.join(output,'Outage Manager Trainer.html'),page);
console.log(output);
