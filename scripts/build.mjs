import fs from 'node:fs';import {execFileSync} from 'node:child_process';
const target=process.argv[2]||JSON.parse(fs.readFileSync('release/default-product.json'));
if(!['cloud','offline','pages'].includes(target))throw Error('Unknown build target');
const product=target==='pages'?'cloud':target;
execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build','--mode',target==='cloud'?'production':target],{stdio:'inherit'});
const products=JSON.parse(fs.readFileSync('release/products.json'));let commit;
try{commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}catch{commit=JSON.parse(fs.readFileSync('SOURCE.json')).commit;}
const out=target==='cloud'?'dist':`dist/${target}`;
const metadata=target==='pages'?{...products.cloud,base:'/'}:products[product];
fs.writeFileSync(out+'/release-info.json',JSON.stringify({product,...metadata,commit,build:'npm ci; npm run build'+(target==='cloud'?'':`:${target}`)},null,2));

let licenses='Third-party packages retain their respective licenses.\n';for(const name of ['vue','@vue/runtime-core','@vue/runtime-dom','@vue/reactivity','@vue/shared','sortablejs','fractional-indexing','oauth4webapi','workbox-window']){for(const filename of ['LICENSE','LICENSE.md','LICENSE.txt']){const file='node_modules/'+name+'/'+filename;if(fs.existsSync(file)){licenses+='\n--- '+name+' ---\n'+fs.readFileSync(file,'utf8');break;}}}fs.writeFileSync(out+'/THIRD_PARTY_LICENSES.txt',licenses);
