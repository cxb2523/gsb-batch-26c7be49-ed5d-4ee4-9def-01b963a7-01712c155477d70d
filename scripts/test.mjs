import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const files=[];async function walk(dir){for(const item of await readdir(dir,{withFileTypes:true})){const full=path.join(dir,item.name);if(item.isDirectory())await walk(full);else if(/\.test\.(?:m?js)$/.test(item.name))files.push(full);}}
await walk('tests');await walk('dist/packages');
const result=spawnSync(process.execPath,['--test',...files],{stdio:'inherit'});process.exitCode=result.status||0;
