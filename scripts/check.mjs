import {readdir,readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const root=path.resolve('dist');let count=0;
async function walk(dir){for(const entry of await readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())await walk(file);else if(entry.name.endsWith('.js')){const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});if(result.status!==0)throw Error(result.stderr);const source=await readFile(file,'utf8');for(const match of source.matchAll(/(?:from\s+|import\s*)['"](\.[^'"]+)['"]/g)){const target=path.resolve(path.dirname(file),match[1]);try{await stat(target);}catch{throw Error(`Missing import ${match[1]} in ${path.relative(root,file)}`);}}count++;}}}
await walk(root);const html=await readFile(path.join(root,'index.html'),'utf8');for(const match of html.matchAll(/(?:href|src)="(\/[^"?#]+)"/g))await stat(path.join(root,match[1]));
console.log(`Validated ${count} JavaScript modules, relative imports, and entry assets.`);
